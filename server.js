/* bluff? 联机服务器：提供德州扑克、21 点、百家乐和跑马四个页面，并在同一房间的玩家之间转发消息。
   不依赖任何第三方包，Node 18+ 直接运行：node server.js
   牌局逻辑全部在房主的浏览器里运行；服务器转发联机状态并审核房间聊天。 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const chatPolicy = require('./chat-policy.js');

const PORT = +process.env.PORT || 3000;
const MAX_PLAYERS = 8;
const ROOM_IDLE_MS = 10 * 60 * 1000;
const DROP_KEEP_MS = 2 * 60 * 1000;
const PAGE = path.join(__dirname, 'index.html');
const SHELL_PAGE = path.join(__dirname, 'play.html');
const BJ_PAGE = path.join(__dirname, 'blackjack.html');
const BAC_PAGE = path.join(__dirname, 'baccarat.html');
const RACE_PAGE = path.join(__dirname, 'race.html');
const GAMES = {holdem:'德州扑克', '21':'21 点', bac:'百家乐', race:'跑马'};
const gameOf = v => Object.prototype.hasOwnProperty.call(GAMES, v) ? v : 'holdem';
const crypto = require('crypto');
/* admin password: set ADMIN_PASSWORD on the host to override; otherwise only this salted hash is kept here */
const ADMIN_SALT = '135cc77c600ba6a5c4ba45e065bbf2a5', ADMIN_HASH = 'f10b44b1f139ea9e43ddde1d49479ecb46f2ea8e6792e5374718c15b8da8bcfa';
const adminTries = new Map();
function adminOk(pw, ip){
  const now = Date.now(), t = (adminTries.get(ip) || []).filter(x => now - x < 60000);
  if (t.length >= 8) return false;
  t.push(now); adminTries.set(ip, t);
  pw = String(pw || '');
  if (process.env.ADMIN_PASSWORD) return pw.length === process.env.ADMIN_PASSWORD.length && crypto.timingSafeEqual(Buffer.from(pw), Buffer.from(process.env.ADMIN_PASSWORD));
  const got = crypto.pbkdf2Sync(pw, Buffer.from(ADMIN_SALT, 'hex'), 200000, 32, 'sha256');
  return crypto.timingSafeEqual(got, Buffer.from(ADMIN_HASH, 'hex'));
}

/* 九州修仙跑团 (/xiu)：只给自己玩的单人页面。浏览器保管存档，这里只做两件事：
   核对口令，再带上系统提示词把对话转给 DeepSeek。API key 和口令都只在环境变量里。 */
const XIU_PAGE = path.join(__dirname, 'xiu.html');
const XIU_PROMPT_FILE = path.join(__dirname, 'xiu-prompt.md');
const XIU_LIMIT = Math.max(1, +process.env.XIU_DAILY_LIMIT || 300);
const xiuFails = new Map();
const xiuUse = {day:'', count:0, inflight:0};
/* Render's proxy appends the real address, so trust the last X-Forwarded-For entry, not the first one the client can write. */
function clientIp(req){ const f = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean); return f.length ? f[f.length - 1] : String(req.socket.remoteAddress || ''); }
const xiuAllFails = [];
function xiuAuth(req){
  const want = process.env.XIU_PASSWORD || '';
  if (!want) return {status:503, error:'服务器还没设置 XIU_PASSWORD'};
  const ip = clientIp(req), now = Date.now();
  while (xiuAllFails.length && now - xiuAllFails[0] > 10 * 60000) xiuAllFails.shift();
  xiuFails.forEach((v, k) => { if (!v.length || now - v[v.length - 1] > 10 * 60000) xiuFails.delete(k); });
  const fails = (xiuFails.get(ip) || []).filter(t => now - t < 10 * 60000);
  if (fails.length >= 8 || xiuAllFails.length >= 40) return {status:429, error:'口令错太多次了，十分钟后再试'};
  const got = Buffer.from(String(req.headers['x-xiu-pass'] || ''));
  const a = crypto.createHash('sha256').update(got).digest(), b = crypto.createHash('sha256').update(want).digest();
  if (!crypto.timingSafeEqual(a, b)){ fails.push(now); xiuFails.set(ip, fails); xiuAllFails.push(now); return {status:403, error:'口令不对'}; }
  xiuFails.delete(ip);
  return null;
}
async function xiuTurn(req, res){
  const deny = xiuAuth(req);
  if (deny) return json(res, deny.status, {error:deny.error});
  if (!process.env.DEEPSEEK_API_KEY) return json(res, 503, {error:'服务器还没设置 DEEPSEEK_API_KEY'});
  const b = await readBody(req, 256 * 1024);
  const msgs = (Array.isArray(b.messages) ? b.messages : []).slice(-24)
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map(m => ({role:m.role, content:m.content.slice(0, 20000)}));
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return json(res, 400, {error:'没有玩家行动'});
  if (msgs.reduce((n, m) => n + m.content.length, 0) > 90000) return json(res, 413, {error:'上下文太长了'});
  const now = Date.now(), day = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  if (xiuUse.day !== day){ xiuUse.day = day; xiuUse.count = 0; }
  if (xiuUse.count >= XIU_LIMIT) return json(res, 429, {error:`今天已经用了 ${XIU_LIMIT} 回合，明天再来`});
  if (xiuUse.inflight >= 2) return json(res, 429, {error:'上一回合还没写完，稍等'});
  xiuUse.count++; xiuUse.inflight++;
  const ctrl = new AbortController();
  let wrote = false;
  res.on('close', () => { if (!res.writableEnded) ctrl.abort(); });
  try {
    const up = await fetch((process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com') + '/chat/completions', {
      method:'POST', signal:ctrl.signal,
      headers:{'Content-Type':'application/json', Authorization:'Bearer ' + process.env.DEEPSEEK_API_KEY},
      body:JSON.stringify({
        model:process.env.DEEPSEEK_MODEL || 'deepseek-flash',
        messages:[{role:'system', content:fs.readFileSync(XIU_PROMPT_FILE, 'utf8')}, ...msgs],
        stream:true, max_tokens:3000, temperature:1.0,
        thinking:{type:'disabled'},
      }),
    });
    if (!up.ok){
      const t = (await up.text()).slice(0, 300);
      xiuUse.count--;
      return json(res, 502, {error:`DeepSeek 返回 ${up.status}：${t}`});
    }
    res.writeHead(200, {'Content-Type':'text/plain; charset=utf-8', 'Cache-Control':'no-store', 'X-Accel-Buffering':'no'});
    const dec = new TextDecoder();
    let buf = '';
    const line = l => {
      l = l.trim();
      if (!l.startsWith('data:')) return;
      const data = l.slice(5).trim();
      if (data === '[DONE]') return;
      try {
        const c = JSON.parse(data).choices?.[0]?.delta?.content;
        if (c){ res.write(c); wrote = true; }
      } catch (e) {}
    };
    for await (const chunk of up.body){
      buf += dec.decode(chunk, {stream:true});
      let i;
      while ((i = buf.indexOf('\n')) >= 0){ line(buf.slice(0, i)); buf = buf.slice(i + 1); }
    }
    line(buf + dec.decode());
    res.end();
  } catch (e) {
    if (!wrote) xiuUse.count--;
    if (!res.headersSent) json(res, 502, {error:'连不上 DeepSeek：' + e.message});
    else res.end();
  } finally {
    xiuUse.inflight--;
  }
}

/* room code -> {code, host, clients: Map(id -> {id, name, res, role, alive}), touched} */
const rooms = new Map();
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode(){
  for (;;){
    let c = '';
    for (let i = 0; i < 4; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
}
const cleanId = v => String(v || '').replace(/[^\w-]/g, '').slice(0, 40);
const cleanName = v => String(v || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 8);

function push(client, msg){
  if (!client.res) return;
  try { client.res.write(`data: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}\n\n`); } catch (e) {}
}
function roster(room){
  return [...room.clients.values()].map(c => ({id:c.id, name:c.name, host:c.id === room.host, online:!!c.res}));
}
function tellHost(room, msg){ const h = room.clients.get(room.host); if (h) push(h, msg); }

function prepareChat(room, id, input){
  const client = room.clients.get(id), now = Date.now();
  if (room.game !== 'holdem' || !client?.res || client.res.destroyed || client.res.writableEnded)
    return {status:403,error:'请先连接房间，再发送消息。'};
  client.chatAttempts = (client.chatAttempts || []).filter(t => now - t < 10000);
  if (client.chatAttempts.length >= 8) return {status:429,error:'发送太频繁，稍后再试。'};
  client.chatAttempts.push(now);
  const result = chatPolicy.validate(input);
  if (!result.ok) return {status:400,error:result.error,code:result.code};
  // Free typing is closed to players who still hold cards in the running hand.
  if (result.q == null && room.chatLocked?.has(id)) return {status:403,error:chatPolicy.LOCKED_ERROR,code:'locked'};
  if (now - (client.chatSentAt || 0) < 1200) return {status:429,error:'发得有点快，稍等一下。'};
  const msg = {t:'chat',room:room.code,id:crypto.randomUUID(),from:id,
    name:chatPolicy.validate({text:client.name}).ok ? client.name : '玩家',text:result.text,at:now};
  if (result.q != null) msg.q = result.q;
  return {msg,client};
}
function publishChat(room, prepared){
  prepared.client.chatSentAt = prepared.msg.at;
  room.touched = prepared.msg.at;
  room.chat = [...(room.chat || []),prepared.msg].slice(-50);
  room.clients.forEach(client => push(client,prepared.msg));
}

function readBody(req, limit = 512 * 1024){
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', d => { size += d.length; if (size > limit){ reject(new Error('too big')); req.destroy(); } else chunks.push(d); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function json(res, code, obj){
  res.writeHead(code, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store'});
  res.end(JSON.stringify(obj));
}

function openStream(req, res, q){
  const room = rooms.get(String(q.get('room') || '').toUpperCase());
  const id = cleanId(q.get('id')), name = cleanName(q.get('name')) || '玩家';
  res.writeHead(200, {'Content-Type':'text/event-stream; charset=utf-8', 'Cache-Control':'no-store', 'Connection':'keep-alive', 'X-Accel-Buffering':'no'});
  res.write('retry: 2000\n\n');
  const fail = msg => { res.write(`data: ${JSON.stringify({t:'error', msg})}\n\n`); res.end(); };
  if (!id) return fail('缺少玩家编号');
  if (!room) return fail('房间不存在，可能已经关闭了');
  const game = gameOf(q.get('game'));
  if (room.game !== game) return fail(`这是${GAMES[room.game]}的房间，请在${GAMES[room.game]}页面加入`);
  if (room.banned && room.banned.has(id)) return fail('你已被房主请出这个房间');
  let c = room.clients.get(id);
  if (!c){
    /* people who dropped and never came back stop holding a place */
    room.clients.forEach((o, k) => { if (!o.res && k !== room.host && Date.now() - (o.dropped || 0) > DROP_KEEP_MS) room.clients.delete(k); });
    if (room.clients.size >= MAX_PLAYERS) return fail('房间已满（最多 8 人）');
    c = {id, name, res:null};
    room.clients.set(id, c);
  }
  /* the same player opened the room again (another tab, or WeChat reopened the link): the newest window takes over the seat */
  if (c.res && c.res !== res){ push(c, {t:'replaced'}); try { c.res.end(); } catch (e) {} }
  c.res = res; c.name = name; room.touched = Date.now();
  push(c, {t:'welcome', room:room.code, host:room.host, you:id});
  if (room.game === 'holdem') push(c, {t:'chat-history',room:room.code,messages:room.chat || []});
  if (id !== room.host) tellHost(room, {t:'join', id, name});
  room.clients.forEach(o => push(o, {t:'roster', list:roster(room)}));
  req.on('close', () => {
    if (c.res !== res) return;
    c.res = null; c.dropped = room.touched = Date.now();
    if (id === room.host) room.clients.forEach(o => { if (o !== c) push(o, {t:'hostgone'}); });
    else tellHost(room, {t:'drop', id});
    room.clients.forEach(o => push(o, {t:'roster', list:roster(room)}));
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  try {
    if (req.method === 'GET' && (p === '/' || p === '/index.html')){
      const html = fs.readFileSync(SHELL_PAGE);
      res.writeHead(200, {'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-cache'});
      return res.end(html);
    }
    if (req.method === 'GET' && p === '/game.html'){
      res.writeHead(200, {'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache'});
      return res.end(fs.readFileSync(PAGE));
    }
    const uiFile = ['/orientation-shell.js','/ui-v2.js','/ui-v2.css','/court-dealers.js','/court-dealers.css','/poker-ai.js','/chat-policy.js','/room-chat.css'].includes(p) ? path.join(__dirname,p.slice(1))
      : /^\/assets\/table-v2\/(?:icons\/)?[a-z0-9-]+\.(?:png|webp|svg|ttf)$/.test(p) ? path.join(__dirname,'public',p) : null;
    if ((req.method === 'GET' || req.method === 'HEAD') && uiFile){
      if (!fs.existsSync(uiFile)){ res.writeHead(404); return res.end(); }
      const mime={'.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png','.svg':'image/svg+xml','.ttf':'font/ttf','.webp':'image/webp'}[path.extname(uiFile)];
      res.writeHead(200,{'Content-Type':mime,'Cache-Control':'no-cache'});
      return res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(uiFile));
    }
    if (req.method === 'GET' && (p === '/21' || p === '/blackjack.html' || p === '/blackjack')){
      const html = fs.readFileSync(BJ_PAGE);
      res.writeHead(200, {'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-cache'});
      return res.end(html);
    }
    if (req.method === 'GET' && (p === '/bac' || p === '/baccarat.html' || p === '/baccarat')){
      const html = fs.readFileSync(BAC_PAGE);
      res.writeHead(200, {'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-cache'});
      return res.end(html);
    }
    if (req.method === 'GET' && (p === '/race' || p === '/race.html' || p === '/horse')){
      const html = fs.readFileSync(RACE_PAGE);
      res.writeHead(200, {'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-cache'});
      return res.end(html);
    }
    if (req.method === 'GET' && (p === '/xiu' || p === '/xiu/' || p === '/xiu.html')){
      res.writeHead(200, {'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-cache', 'X-Robots-Tag':'noindex'});
      return res.end(fs.readFileSync(XIU_PAGE));
    }
    if (req.method === 'GET' && (p === '/xiu-engine.js' || p === '/xiu-fx.js')){
      res.writeHead(200, {'Content-Type':'text/javascript; charset=utf-8', 'Cache-Control':'no-cache'});
      return res.end(fs.readFileSync(path.join(__dirname, p.slice(1))));
    }
    if (req.method === 'POST' && p === '/api/xiu/check'){
      const deny = xiuAuth(req);
      return deny ? json(res, deny.status, {error:deny.error}) : json(res, 200, {ok:true, model:process.env.DEEPSEEK_MODEL || 'deepseek-flash', key:!!process.env.DEEPSEEK_API_KEY});
    }
    if (req.method === 'POST' && p === '/api/xiu/turn') return await xiuTurn(req, res);
    const art = /^\/assets\/dealers\/(Sally|Nemo|Xiao_Nuo|Nai_Wa|Yi)\.png$/.exec(p);
    if ((req.method === 'GET' || req.method === 'HEAD') && art){
      res.writeHead(200, {'Content-Type':'image/png', 'Cache-Control':'public, max-age=604800'});
      return res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(path.join(__dirname, 'public', 'assets', 'dealers', art[1] + '.png')));
    }
    if (p === '/api/ping') return json(res, 200, {ok:true});
    if (p === '/api/events' && req.method === 'GET') return openStream(req, res, u.searchParams);
    if (req.method === 'POST' && p === '/api/create'){
      const b = await readBody(req), id = cleanId(b.id);
      if (!id) return json(res, 400, {error:'缺少玩家编号'});
      const code = newCode();
      rooms.set(code, {code, host:id, clients:new Map(), touched:Date.now(), game:gameOf(b.game)});
      return json(res, 200, {room:code});
    }
    if (req.method === 'POST' && p === '/api/chat'){
      const b = await readBody(req, 8 * 1024), id = cleanId(b.id);
      const room = rooms.get(String(b.room || '').toUpperCase());
      if (!room || !room.clients.has(id)) return json(res, 404, {error:'不在房间里'});
      const prepared = prepareChat(room,id,b);
      if (!prepared.msg) return json(res,prepared.status,{error:prepared.error,code:prepared.code});
      publishChat(room,prepared);
      return json(res,200,{ok:true,id:prepared.msg.id});
    }
    if (req.method === 'POST' && p === '/api/send'){
      const b = await readBody(req);
      const room = rooms.get(String(b.room || '').toUpperCase()), id = cleanId(b.id);
      if (!room || !room.clients.has(id)) return json(res, 404, {error:'不在房间里'});
      // Old clients use this relay for quick chat. They get the same validation
      // as the dedicated endpoint; no unreviewed chat or history can be relayed.
      const batch = (Array.isArray(b.batch) ? b.batch : []).filter(m => m && typeof m === 'object');
      if (batch.some(m => m.msg?.t === 'chat-history')) return json(res,403,{error:'不能发送聊天历史。'});
      const chats = batch.filter(m => m.msg?.t === 'chat');
      if (chats.length > 1) return json(res,429,{error:'一次只能发送一条聊天消息。'});
      const chat = chats.length ? prepareChat(room,id,chats[0].msg) : null;
      if (chat && !chat.msg) return json(res,chat.status,{error:chat.error,code:chat.code});
      room.touched = Date.now();
      for (const m of batch){
        if (m.msg?.t === 'chat'){ publishChat(room,chat); continue; }
        if (m.to === 'server'){
          // The host's browser runs the hand, so only the host says who is still in it.
          if (id === room.host && m.msg?.t === 'chat-lock' && Array.isArray(m.msg.ids))
            room.chatLocked = new Set(m.msg.ids.slice(0, MAX_PLAYERS).map(cleanId).filter(Boolean));
          continue;
        }
        const body = Object.assign({}, m.msg, {from:id}); delete body.sys;   /* only the server marks messages as sys */
        const payload = JSON.stringify(body);
        if (m.to === '*') room.clients.forEach(c => push(c, payload));
        else if (id === room.host){ const c = room.clients.get(cleanId(m.to)); if (c) push(c, payload); }
        else tellHost(room, payload);   /* guests can only talk to the host (or everyone) */
      }
      return json(res, 200, {ok:true});
    }
    if (req.method === 'POST' && p === '/api/admin'){
      const b = await readBody(req, 64 * 1024);
      const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
      if (!adminOk(b.password, ip)) return json(res, 403, {error:'密码不对'});
      if (b.check) return json(res, 200, {ok:true});
      const room = rooms.get(String(b.room || '').toUpperCase()), id = cleanId(b.id);
      if (!room || !room.clients.has(id)) return json(res, 404, {error:'不在房间里'});
      const edits = (Array.isArray(b.edits) ? b.edits : []).slice(0, 8).map(e => ({name:String(e && e.name || '').slice(0, 12), chips:Math.max(0, Math.min(10000000, Math.round(+(e && e.chips)) || 0))}));
      tellHost(room, {t:'admin', sys:true, edits, from:id});
      return json(res, 200, {ok:true});
    }
    /* the host asks someone to leave: they are disconnected and can't come back with the same id */
    if (req.method === 'POST' && p === '/api/kick'){
      const b = await readBody(req);
      const room = rooms.get(String(b.room || '').toUpperCase()), id = cleanId(b.id), who = cleanId(b.target);
      if (!room || id !== room.host) return json(res, 403, {error:'只有房主能请人离开'});
      if (!who || who === room.host) return json(res, 400, {error:'不能请出这个人'});
      (room.banned || (room.banned = new Set())).add(who);
      const c = room.clients.get(who);
      if (c){
        push(c, {t:'kicked'});
        if (c.res) try { c.res.end(); } catch (e) {}
        room.clients.delete(who);
      }
      tellHost(room, {t:'leave', id:who});
      room.clients.forEach(o => push(o, {t:'roster', list:roster(room)}));
      return json(res, 200, {ok:true});
    }
    if (req.method === 'POST' && p === '/api/leave'){
      const b = await readBody(req);
      const room = rooms.get(String(b.room || '').toUpperCase()), id = cleanId(b.id);
      if (room && room.clients.has(id)){
        const c = room.clients.get(id);
        if (c.res) try { c.res.end(); } catch (e) {}
        room.clients.delete(id);
        if (id === room.host){ room.clients.forEach(o => push(o, {t:'closed'})); rooms.delete(room.code); }
        else { tellHost(room, {t:'leave', id}); room.clients.forEach(o => push(o, {t:'roster', list:roster(room)})); }
      }
      return json(res, 200, {ok:true});
    }
    res.writeHead(404, {'Content-Type':'text/plain; charset=utf-8'}); res.end('not found');
  } catch (e) {
    if (!res.headersSent) json(res, 400, {error:'bad request'});
  }
});

/* keep streams alive through proxies, close rooms nobody uses */
setInterval(() => {
  const now = Date.now();
  rooms.forEach((room, code) => {
    room.clients.forEach(c => { if (c.res) try { c.res.write(': ping\n\n'); } catch (e) {} });
    const anyone = [...room.clients.values()].some(c => c.res);
    if (!anyone && now - room.touched > ROOM_IDLE_MS) rooms.delete(code);
  });
}, 20000);

server.listen(PORT, () => console.log(`德州扑克联机服务器已启动：http://localhost:${PORT}`));
