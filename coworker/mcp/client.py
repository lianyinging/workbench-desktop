"""MCPManager — our own thin async MCP client over the official `mcp` SDK.

Async-native (no `nest_asyncio`, no second event loop): each server runs in a dedicated
asyncio task that opens the transport + `ClientSession`, keeps them alive until shutdown,
then closes them in the *same* task — required because the SDK's transports use anyio cancel
scopes that must be entered and exited on one task. Tool calls are awaited from any task on
the same loop, which is safe.

Tool execution from the (sync) ToolRegistry bridges back here via
`run_coroutine_threadsafe` — see `coworker/mcp/tools.py`.
"""

from __future__ import annotations

import asyncio
import tempfile
from contextlib import AsyncExitStack
from typing import Any, IO, Optional

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from mcp.client.streamable_http import streamablehttp_client

from .config import MCPServerDef


_STDERR_TAIL_LINES = 20
_STDERR_TAIL_CHARS = 1500
# OPC / remote HTTP gateways can take several seconds for tools/list; without a
# ceiling, a stuck streamable session holds「测试中」forever and blocks others
# (ensure used to keep the global lock for the whole connect).
_HTTP_CONNECT_TIMEOUT_S = 60.0


def _read_tail(errfile: Optional[IO[str]]) -> Optional[str]:
    """Last few lines of a captured stderr file — the crash evidence, not the log."""
    if errfile is None:
        return None
    try:
        errfile.seek(0)
        text = errfile.read()
    except (OSError, ValueError):
        return None
    lines = [ln for ln in text.strip().splitlines() if ln.strip()]
    if not lines:
        return None
    return "\n".join(lines[-_STDERR_TAIL_LINES:])[-_STDERR_TAIL_CHARS:]


class _Conn:
    def __init__(
        self,
        session: ClientSession,
        tools: list[Any],
        *,
        fingerprint: Optional[str] = None,
        owner_name: str = "",
    ) -> None:
        self.session = session
        self.tools = tools  # list[mcp.types.Tool]
        self.shutdown = asyncio.Event()
        self.fingerprint = fingerprint
        self.owner_name = owner_name  # the server name whose _serve owns the transport


def _http_fingerprint(server: MCPServerDef) -> Optional[str]:
    """Same URL+Authorization → one Streamable HTTP session (OPC aliases)."""
    if server.transport != "http" or not server.url:
        return None
    headers = server.headers or {}
    auth = headers.get("Authorization") or headers.get("authorization") or ""
    return f"{server.url}\n{auth}"


class MCPManager:
    """Owns persistent MCP connections keyed by server name; lazy-connects on demand."""

    def __init__(self, secrets: Any = None) -> None:
        self._conns: dict[str, _Conn] = {}
        self._tasks: dict[str, asyncio.Task] = {}
        self._http_by_fp: dict[str, _Conn] = {}
        self._http_inflight: dict[str, asyncio.Future] = {}
        self._stderr_tails: dict[str, str] = {}
        self._lock = asyncio.Lock()
        # SecretStore for OAuth servers' token persistence (mcp/oauth.py); lazy default
        # so library/CLI construction without secrets keeps working.
        self._secrets = secrets

    async def ensure(self, server: MCPServerDef, *, interactive: bool = False) -> _Conn:
        """Return a live connection for `server`, connecting (once) if needed.

        `interactive=True` (explicit connect actions only) lets an OAuth server run
        the browser sign-in flow; the default refuses it — stored tokens and silent
        refresh still work, but a server that insists on re-authorization raises
        InteractiveAuthRequired instead of hijacking the user's browser.

        The lock only covers bookkeeping: waiting for the transport must happen
        outside it, otherwise one hung HTTP server freezes every other Test/connect
        (and the UI chip stays on「测试中」).

        HTTP servers that share URL+Authorization (OPC `opc-gateway` / `股票` / …)
        reuse one Streamable session instead of opening N parallel connects.
        """
        fp = _http_fingerprint(server)
        wait_fp: asyncio.Future | None = None
        ready: asyncio.Future | None = None
        async with self._lock:
            existing = self._conns.get(server.name)
            if existing is not None:
                return existing
            if fp and fp in self._http_by_fp:
                shared = self._http_by_fp[fp]
                self._conns[server.name] = shared
                return shared
            if fp and fp in self._http_inflight:
                wait_fp = self._http_inflight[fp]
            else:
                in_flight = self._tasks.get(server.name)
                if in_flight is not None:
                    wait_fp = None  # fall through to name-based wait below
                else:
                    ready = asyncio.get_running_loop().create_future()
                    if fp:
                        self._http_inflight[fp] = ready
                    self._tasks[server.name] = asyncio.create_task(
                        self._serve(
                            server, ready, interactive=interactive, fingerprint=fp
                        )
                    )

        if wait_fp is not None:
            try:
                if server.transport == "http":
                    conn = await asyncio.wait_for(asyncio.shield(wait_fp), timeout=_HTTP_CONNECT_TIMEOUT_S)
                else:
                    conn = await wait_fp
            except Exception:
                return await self.ensure(server, interactive=interactive)
            async with self._lock:
                self._conns[server.name] = conn
            return conn

        if ready is None:
            # Name-level in-flight without fingerprint sharing.
            in_flight = self._tasks.get(server.name)
            if in_flight is not None:
                try:
                    await in_flight
                except Exception:
                    pass
                return await self.ensure(server, interactive=interactive)
            return await self.ensure(server, interactive=interactive)

        try:
            if server.transport == "http":
                conn = await asyncio.wait_for(ready, timeout=_HTTP_CONNECT_TIMEOUT_S)
            else:
                conn = await ready
        except asyncio.TimeoutError:
            task = self._tasks.get(server.name)
            if task is not None:
                task.cancel()
            if fp:
                async with self._lock:
                    self._http_inflight.pop(fp, None)
            raise TimeoutError(
                f"MCP server '{server.name}' connect timed out after "
                f"{int(_HTTP_CONNECT_TIMEOUT_S)}s"
            )
        except Exception:
            if fp:
                async with self._lock:
                    self._http_inflight.pop(fp, None)
            raise
        async with self._lock:
            self._conns[server.name] = conn
            if conn.fingerprint:
                self._http_by_fp[conn.fingerprint] = conn
            if fp:
                self._http_inflight.pop(fp, None)
        return conn

    async def tools(self, server: MCPServerDef) -> list[Any]:
        return (await self.ensure(server)).tools

    async def verify(self, server: MCPServerDef, *, interactive: bool = False) -> _Conn:
        """A REAL health check for explicit Test actions. `ensure` returns a cached
        connection untouched, which made Test-on-Live a silent no-op that could not
        detect a dead server (owner-hit 2026-08-21). Here a cached connection is
        round-tripped (tools/list, refreshing the tool set); a dead one is torn
        down and reconnected fresh."""
        conn = self._conns.get(server.name)
        if conn is not None:
            try:
                listed = await asyncio.wait_for(conn.session.list_tools(), timeout=20)
                conn.tools = list(listed.tools)
                return conn
            except Exception:
                fp = conn.fingerprint
                owner = conn.owner_name or server.name
                conn.shutdown.set()
                task = self._tasks.pop(owner, None)
                if task is not None:
                    try:
                        await asyncio.wait_for(asyncio.shield(task), timeout=5)
                    except Exception:
                        task.cancel()
                self._conns.pop(server.name, None)
                if fp:
                    self._http_by_fp.pop(fp, None)
        return await self.ensure(server, interactive=interactive)

    def last_stderr(self, name: str) -> Optional[str]:
        """Stderr tail from the most recent failed startup of `name`, if any."""
        return self._stderr_tails.get(name)

    async def call(
        self, name: str, tool: str, arguments: Optional[dict[str, Any]]
    ) -> Any:
        conn = self._conns.get(name)
        if conn is None:
            raise RuntimeError(f"MCP server not connected: {name}")
        result = await conn.session.call_tool(tool, arguments or {})
        return _result_payload(result)

    async def aclose(self) -> None:
        for conn in self._conns.values():
            conn.shutdown.set()
        for task in list(self._tasks.values()):
            try:
                await asyncio.wait_for(asyncio.shield(task), timeout=5)
            except (asyncio.TimeoutError, Exception):
                task.cancel()
        self._conns.clear()
        self._tasks.clear()
        self._http_by_fp.clear()
        self._http_inflight.clear()

    # -- per-server lifecycle (one task owns enter+exit) ------------------------
    async def _serve(
        self,
        server: MCPServerDef,
        ready: asyncio.Future,
        *,
        interactive: bool = False,
        fingerprint: Optional[str] = None,
    ) -> None:
        errfile = None
        try:
            async with AsyncExitStack() as stack:
                if server.transport == "http":
                    if not server.url:
                        raise ValueError(
                            f"MCP server '{server.name}' is http but has no url"
                        )
                    auth = None
                    if server.auth == "oauth":
                        from ..secrets import SecretStore
                        from .oauth import build_auth

                        if self._secrets is None:
                            self._secrets = SecretStore()
                        auth = build_auth(
                            server.name,
                            server.url,
                            self._secrets,
                            interactive=interactive,
                        )
                    read, write, *_ = await stack.enter_async_context(
                        streamablehttp_client(
                            server.url, headers=server.headers or None, auth=auth
                        )
                    )
                else:
                    if not server.command:
                        raise ValueError(
                            f"MCP server '{server.name}' is stdio but has no command"
                        )
                    params = StdioServerParameters(
                        command=server.command,
                        args=server.args,
                        env=server.env or None,
                        cwd=server.cwd,
                    )
                    # Capture the child's stderr so a startup crash leaves evidence
                    # the UI can show (the SDK needs a real file descriptor here).
                    errfile = tempfile.TemporaryFile(
                        mode="w+", encoding="utf-8", errors="replace"
                    )
                    read, write = await stack.enter_async_context(
                        stdio_client(params, errlog=errfile)
                    )
                session = await stack.enter_async_context(ClientSession(read, write))
                await session.initialize()
                listed = await session.list_tools()
                conn = _Conn(
                    session,
                    list(listed.tools),
                    fingerprint=fingerprint,
                    owner_name=server.name,
                )
                self._stderr_tails.pop(server.name, None)
                if fingerprint:
                    self._http_by_fp[fingerprint] = conn
                if not ready.done():
                    ready.set_result(conn)
                await conn.shutdown.wait()
        except Exception as exc:  # connection / init failure
            tail = _read_tail(errfile)
            if tail:
                self._stderr_tails[server.name] = tail
            if not ready.done():
                ready.set_exception(exc)
        finally:
            if errfile is not None:
                try:
                    errfile.close()
                except OSError:
                    pass
            # Drop every alias that pointed at this transport.
            for name, c in list(self._conns.items()):
                if c.owner_name == server.name or (
                    fingerprint and c.fingerprint == fingerprint
                ):
                    self._conns.pop(name, None)
            if fingerprint:
                self._http_by_fp.pop(fingerprint, None)
                self._http_inflight.pop(fingerprint, None)
            self._tasks.pop(server.name, None)
            self._conns.pop(server.name, None)


def _result_payload(result: Any) -> Any:
    """Flatten a CallToolResult into something the engine can serialize for the model."""
    texts: list[str] = []
    for block in getattr(result, "content", None) or []:
        text = getattr(block, "text", None)
        if text is not None:
            texts.append(text)
        else:  # non-text content (image/resource) — describe it
            texts.append(f"[{getattr(block, 'type', 'content')}]")
    body = "\n".join(texts)
    if getattr(result, "isError", False):
        return {"error": body or "MCP tool error"}
    structured = getattr(result, "structuredContent", None)
    if structured is not None and not body:
        return structured
    return body
