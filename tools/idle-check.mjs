// Paper Reader: idle CPU check. Start Chrome with --remote-debugging-port=9347 (PORT env to change),
// open the app on the screen to test, then: node tools/idle-check.mjs   (Node 22+, no packages needed)
// Pass: LayoutCount, RecalcStyleCount and ScriptDuration all 0 over 10 s of idle.
const list = await (await fetch('http://127.0.0.1:' + (process.env.PORT || 9347) + '/json/list')).json();
const ws = new WebSocket(list.find(t => t.type === 'page').webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let id = 0; const pend = {}; ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend[d.id]) pend[d.id](d); };
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
await send('Performance.enable');
const get = async () => Object.fromEntries((await send('Performance.getMetrics')).result.metrics.map(m => [m.name, m.value]));
await new Promise(r => setTimeout(r, 2000));
const a = await get(); await new Promise(r => setTimeout(r, 10000)); const b = await get();
const d = (k) => +(b[k] - a[k]).toFixed(4);
console.log(JSON.stringify({ seconds: 10, LayoutCount: d('LayoutCount'), RecalcStyleCount: d('RecalcStyleCount'), ScriptDuration: d('ScriptDuration'), TaskDuration: d('TaskDuration'), JSHeapUsedMB: +(b.JSHeapUsedSize/1e6).toFixed(1) }));
ws.close(); process.exit(0);
