// The "phone book" for live notifications (Server-Sent Events).
//
// Each open browser tab keeps one HTTP response open. We remember those
// responses per user, and write to them whenever something happens.
//
// Limitation to know: this list lives in THIS server process's memory. If you
// ever run 2+ server instances, a user connected to instance A will not hear
// events created on instance B. The usual fix is Redis pub/sub or MongoDB
// change streams to share events between instances.

const HEARTBEAT_MS = 25_000;        // keep quiet connections from being cut by proxies
const RETRY_MS = 5_000;             // tells the browser how long to wait before reconnecting
export const MAX_TABS_PER_USER = 5; // stops one account from holding unlimited connections
// After this long the server ends the stream. The browser reconnects by itself,
// and that new request passes through `protect` again: an expired login or a
// revoked session stops receiving notifications. (Env override is for tests.)
const maxStreamMs = () => Number(process.env.NOTIFY_STREAM_MAX_MS) || 60 * 60 * 1000;

const connections = new Map();      // userId -> Set of open responses

const trace = (message) => {
    if (process.env.NOTIFY_TRACE === "true") console.log(`[stream] ${message}`);
};

// SSE wire format: an "event:" line, a "data:" line, then a blank line.
const write = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

export const openTabs = (userId) => connections.get(String(userId))?.size ?? 0;

/** Turn `res` into a live stream for `userId`. Returns false if the user has too many tabs open. */
export function subscribe(userId, res, initialCount) {
    const id = String(userId);
    if (openTabs(id) >= MAX_TABS_PER_USER) return false;

    res.writeHead(200, {
        "Content-Type": "text/event-stream",   // this is what makes it SSE
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",             // tell nginx-style proxies not to buffer
    });
    res.write(`retry: ${RETRY_MS}\n\n`);
    write(res, "unread-count", { count: initialCount }); // start in sync (also after a reconnect)

    if (!connections.has(id)) connections.set(id, new Set());
    connections.get(id).add(res);
    trace(`connected    user=${id} (open tabs: ${openTabs(id)})`);

    const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS); // ":" lines are comments
    const lifetime = setTimeout(() => res.end(), maxStreamMs());               // re-check login hourly

    // res "close" fires in every case: the tab closed, the network dropped, or
    // WE ended the stream (lifetime, password reset, shutdown).
    res.on("close", () => {
        clearInterval(heartbeat);
        clearTimeout(lifetime);
        const tabs = connections.get(id);
        tabs?.delete(res);
        if (tabs?.size === 0) connections.delete(id);
        trace(`disconnected user=${id} (open tabs: ${openTabs(id)})`);
    });
    return true;
}

/** Push an event to every open tab of `userId`. Returns how many tabs received it. */
export function publish(userId, event, data) {
    const tabs = connections.get(String(userId));
    if (!tabs) return 0;
    for (const res of tabs) write(res, event, data);
    return tabs.size;
}

/** Hang up every open tab of `userId` (e.g. after a password reset). Returns how many were closed. */
export function disconnectUser(userId) {
    const tabs = [...(connections.get(String(userId)) ?? [])];
    tabs.forEach((res) => res.end());
    if (tabs.length) trace(`hung up      user=${userId} (${tabs.length} tab(s))`);
    return tabs.length;
}

/** Hang up everyone: used when the server shuts down. Browsers reconnect to the next server. */
export function closeAllStreams() {
    let closed = 0;
    for (const userId of [...connections.keys()]) closed += disconnectUser(userId);
    return closed;
}
