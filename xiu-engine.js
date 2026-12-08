/* 九州修仙跑团：数值引擎。档案由这里保管，模型只给变化量，规则性的结算（回合、恢复、
   闭关、丹毒消退、寿元、小阶进阶、天劫强度、修罗场与魂幡反噬检定）都在这里算。
   浏览器里挂在 window.XiuEngine，Node 里 require 用来测试。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.XiuEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const REALMS = [
    {name:'炼气', life:100,   sense:30,  rate:[3,5],     factor:1,   bonus:0},
    {name:'筑基', life:200,   sense:45,  rate:[2,4],     factor:0.8, bonus:0},
    {name:'结晶', life:300,   sense:55,  rate:[1.5,3],   factor:0.6, bonus:0},
    {name:'金丹', life:500,   sense:65,  rate:[1,3],     factor:0.5, bonus:0},
    {name:'元婴', life:1000,  sense:75,  rate:[0.5,2],   factor:0.4, bonus:10},
    {name:'化神', life:2000,  sense:85,  rate:[0.3,1.5], factor:0.3, bonus:20},
    {name:'悟道', life:3000,  sense:90,  rate:[0.2,1],   factor:0.3, bonus:30},
    {name:'羽化', life:5000,  sense:95,  rate:[0.1,0.8], factor:0.3, bonus:40},
    {name:'登仙', life:10000, sense:100, rate:[0.1,0.5], factor:0.3, bonus:50},
  ];
  const STAGES = ['初期','中期','后期','圆满'];
  const BANNERS = [
    {name:'凡器', souls:0,    jie:0,  backlash:0},
    {name:'灵器', souls:10,   jie:5,  backlash:2},
    {name:'宝器', souls:50,   jie:15, backlash:7},
    {name:'道器', souls:200,  jie:30, backlash:12},
    {name:'仙器', souls:1000, jie:50, backlash:17},
    {name:'混沌至宝', souls:5000, jie:75, backlash:22},
  ];
  const ART_GRADE = {'黄':10,'玄':30,'地':60,'天':100,'仙':200};
  const DELTA_KEYS = ['修为','气血','灵力','神识','业力','功德','丹毒','灵石','魂','贡献','寿元'];
  const DELTA_CAP = {'修为':200,'气血':200,'灵力':200,'神识':30,'业力':10000,'功德':10000,'丹毒':100,'灵石':1000000,'魂':5000,'贡献':1000,'寿元':100};
  const RELATIONS = ['道侣','暧昧','同门','师长','恩人','故交','仇人','死仇','路人'];

  const num = v => (typeof v === 'number' && isFinite(v)) ? v : (typeof v === 'string' && v.trim() !== '' && isFinite(+v) ? +v : 0);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const r1 = v => Math.round(v * 10) / 10;
  const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
  const d100 = rng => 1 + Math.floor(rng() * 100);

  function newGame(rng = Math.random){
    const r = d100(rng), s = d100(rng);
    const root = r <= 85 ? ['金','木','水','火','土'][Math.floor(rng() * 5)] + '灵根' : r <= 95 ? '冰灵根' : '妖族血脉（灵根为' + ['金','木','水','火','土'][Math.floor(rng() * 5)] + '）';
    return {
      v: 1, turn: 1, days: 0,
      name: '', realm: 0, stage: 0,
      xiu: 0, hp: 100, mp: 100, sense: 15, karma: 0, merit: 0, tox: 0, stones: 100,
      souls: 0, contrib: 0, lifeBonus: 0,
      sect: '无', art: '引气诀（黄阶）', art2: '', place: '黑风山脉·破庙', banner: '', charm: '', bounty: 0,
      status: [], items: {'破旧外袍（袖口内侧绣着半个看不清的字）': 1},
      npcs: {}, soulList: [], memo: [], log: [], tags: [],
      shuangxiu: 0, caibu: 0, noPill: 0, backlashFails: 0, ending: '',
      secret: {root, sword: d100(rng) <= 30 ? '有' : '无', origin: ['A','B','C'][Math.floor(rng() * 3)]},
      pending: [],
    };
  }

  const realmOf = st => REALMS[clamp(st.realm, 0, REALMS.length - 1)];
  const bannerOf = st => BANNERS.find(b => b.name === st.banner) || null;
  function lifeMax(st){
    let y = realmOf(st).life;
    if (/雪族/.test(st.sect)) y = Math.round(y * 1.3);
    return y + st.lifeBonus;
  }
  const lifeLeft = st => lifeMax(st) - Math.floor(st.days / 365);
  function artBonus(st){
    const m = /[（(]\s*([黄玄地天仙])阶/.exec(st.art) || /([黄玄地天仙])阶/.exec(st.art);
    return m ? ART_GRADE[m[1]] / 100 : 0;
  }
  function bannerJie(st){ const b = bannerOf(st); return b ? b.jie : 0; }
  function tribulation(st){
    const bj = bannerJie(st);
    const special = Math.min(bj, Math.floor(st.merit / 50) * 5);
    return Math.max(50, Math.round(100 + st.karma / 10 * 2 + bj - st.merit / 10 - special));
  }
  function backlashRate(st){
    const b = bannerOf(st);
    if (!b || !b.backlash) return 0;
    return Math.max(b.name === '混沌至宝' ? 5 : 1, Math.round(b.backlash - st.sense / 10));
  }
  const partners = st => Object.values(st.npcs).filter(n => n.rel === '道侣' && !n.dead);
  function shuraRisk(st){
    const ps = partners(st);
    if (!ps.length) return 0;
    let v = ps.length * 15 - st.sense / 5 + ps.filter(p => /占有欲/.test(p.trait)).length * 10;
    if (/合欢/.test(st.sect)) v -= 10;
    return Math.max(0, Math.round(v));
  }
  function path(st){
    const t = st.tags.slice(-10), z = t.filter(x => x === '正').length, m = t.filter(x => x === '魔').length;
    return {name: z >= 6 ? '正道' : m >= 6 ? '魔道' : '散修之道', zheng: z, mo: m, zhong: t.filter(x => x === '中').length};
  }
  const realmText = st => realmOf(st).name + '·' + STAGES[st.stage];
  const bannerNext = st => { const i = BANNERS.findIndex(b => b.name === st.banner); return i >= 0 && i < BANNERS.length - 1 ? BANNERS[i + 1] : null; };

  /* Rolled before the model is called, so the story follows the dice instead of the other way round. */
  function preTurn(st, rng = Math.random){
    const turn = st.turn + 1, dice = Array.from({length: 6}, () => d100(rng));
    const notes = st.pending.slice();
    const rate = backlashRate(st);
    let backlash = null;
    if (rate){
      const roll = d100(rng);
      backlash = {rate, roll, hit: roll <= rate};
      notes.push(backlash.hit
        ? `魂幡反噬检定：反噬率${rate}%，骰${roll}，反噬发生（触发E07，这已是连续第${st.backlashFails + 1}次${st.backlashFails + 1 >= 3 ? '，触发魂幡反噬结局' : ''}）`
        : `魂幡反噬检定：反噬率${rate}%，骰${roll}，安稳`);
    }
    let shura = null;
    if (turn % 5 === 0 && partners(st).length){
      const risk = shuraRisk(st), roll = d100(rng);
      shura = {risk, roll, hit: roll <= risk};
      notes.push(shura.hit ? `修罗场检定：风险${risk}%，骰${roll}，触发修罗场${risk >= 80 ? '（两名以上道侣同时出现）' : ''}` : `修罗场检定：风险${risk}%，骰${roll}，未触发`);
    }
    if (st.hp <= 0) notes.push('玩家气血已归零：本回合必须处理死亡（夺舍或结局）');
    if (lifeLeft(st) <= 0) notes.push('寿元已尽：若无法立刻突破，触发坐化结局');
    if (st.tox >= 100) notes.push('丹毒已满：触发丹毒爆体结局');
    if (st.stage === 3 && st.xiu >= 100) notes.push(st.realm >= 3 ? '修为已到圆满，天劫将在3回合内降临（可压制拖延）' : '修为已到圆满，可以尝试突破大境界');
    return {turn, dice, backlash, shura, notes};
  }

  function addItem(st, raw, sign){
    const m = /^(.+?)\s*[×xX*]\s*(\d+)$/.exec(str(raw, 60));
    const name = str(m ? m[1] : raw, 40), n = m ? Math.min(999, +m[2]) : 1;
    if (!name) return;
    const left = (st.items[name] || 0) + sign * n;
    if (left > 0) st.items[name] = left; else delete st.items[name];
  }

  function settleTurn(st, pre, out, rng = Math.random){
    st = JSON.parse(JSON.stringify(st));
    out = out && typeof out === 'object' ? out : {};
    const before = snapshot(st), notes = [];
    st.pending = [];
    st.turn = pre.turn;
    const d = out.d && typeof out.d === 'object' ? out.d : {};
    const dv = {};
    DELTA_KEYS.forEach(k => { dv[k] = clamp(num(d[k]), -DELTA_CAP[k], DELTA_CAP[k]); });
    const realm = realmOf(st);
    const sect = str(out.set && out.set['门派'], 30) || st.sect;
    st.xiu += dv['修为'] > 0 ? dv['修为'] * realm.factor : dv['修为'];
    st.hp += dv['气血']; st.mp += dv['灵力']; st.sense += dv['神识'];
    st.karma = Math.max(0, st.karma + dv['业力']); st.merit = Math.max(0, st.merit + dv['功德']);
    st.tox += dv['丹毒'] > 0 && /丹鼎/.test(sect) ? dv['丹毒'] / 2 : dv['丹毒'];
    st.stones = Math.max(0, Math.round(st.stones + dv['灵石']));
    st.souls = Math.max(0, r1(st.souls + dv['魂']));
    st.contrib += dv['贡献']; st.lifeBonus += dv['寿元'];
    const tookPill = dv['丹毒'] > 0;

    const set = out.set && typeof out.set === 'object' ? out.set : {};
    if (str(set['道号'], 12)) st.name = str(set['道号'], 12);
    [['位置','place',30],['门派','sect',30],['功法','art',30],['辅修','art2',30],['魅术','charm',8]].forEach(([k, f, n]) => { if (str(set[k], n)) st[f] = str(set[k], n); });
    if (BANNERS.some(b => b.name === set['魂幡'])) st.banner = set['魂幡'];
    if (set['悬赏'] != null) st.bounty = Math.max(0, Math.round(num(set['悬赏'])));
    if (Array.isArray(set['状态'])) st.status = set['状态'].map(x => str(x, 8)).filter(Boolean).slice(0, 6);

    (Array.isArray(out.npc) ? out.npc : []).slice(0, 12).forEach(n => {
      const name = str(n && n.name, 16);
      if (!name) return;
      const o = st.npcs[name] || (st.npcs[name] = {name, realm:'', sect:'', trait:'', rel:'路人', fav:0, note:'', met:pre.turn, seen:pre.turn});
      if (str(n['境界'], 12)) o.realm = str(n['境界'], 12);
      if (str(n['门派'], 16)) o.sect = str(n['门派'], 16);
      if (str(n['性格'], 16)) o.trait = str(n['性格'], 16);
      if (RELATIONS.includes(n['关系'])){
        // becoming partners needs favour 60 by the rules; a partner named by the story starts there
        if (n['关系'] === '道侣' && o.rel !== '道侣') o.becamePartner = pre.turn;
        o.rel = n['关系'];
      }
      if (str(n.note, 80)) o.note = str(n.note, 80);
      o.fav = clamp(Math.round(o.fav + clamp(num(n['好感变化']), -100, 100)), -100, 100);
      if (o.rel === '道侣' && o.becamePartner === pre.turn) o.fav = Math.max(o.fav, 60);
      o.seen = o.coolAt = pre.turn;
      if (n.dead === true) o.dead = true;
    });
    (Array.isArray(out.souls_add) ? out.souls_add : []).slice(0, 20).forEach(s => {
      if (!s || !str(s.name, 16)) return;
      st.soulList.push({name:str(s.name, 16), sect:str(s['门派'], 16), cause:str(s['死因'], 30), words:str(s['遗言'], 60), turn:pre.turn});
    });
    st.soulList = st.soulList.slice(-60);
    (Array.isArray(out.items_add) ? out.items_add : []).slice(0, 12).forEach(x => addItem(st, x, 1));
    (Array.isArray(out.items_remove) ? out.items_remove : []).slice(0, 12).forEach(x => addItem(st, x, -1));
    if (['正','魔','中'].includes(out.tag)) st.tags = st.tags.concat(out.tag).slice(-10);
    st.shuangxiu += clamp(Math.round(num(out.shuangxiu)), 0, 5);
    st.caibu += clamp(Math.round(num(out.caibu)), 0, 5);
    (Array.isArray(out.memo) ? out.memo : []).slice(0, 5).forEach(m => { if (str(m, 120)) st.memo.push(`第${pre.turn}回合：${str(m, 120)}`); });
    st.memo = st.memo.slice(-30);
    if (str(out.log, 60)) st.log.push({turn: pre.turn, text: str(out.log, 60)});
    st.log = st.log.slice(-200);
    if (str(out.ending, 12)) st.ending = str(out.ending, 12);

    if (pre.backlash) st.backlashFails = pre.backlash.hit ? st.backlashFails + 1 : 0;

    if (out.breakthrough === '成功' && st.stage === 3 && st.realm < REALMS.length - 1){
      st.realm++; st.stage = 0; st.xiu = 0; st.hp = 100; st.mp = 100;
      notes.push(`突破成功，晋入${realmText(st)}`);
    } else if (out.breakthrough === '失败' && st.stage === 3){
      st.xiu = Math.min(st.xiu, 50); st.hp -= 30;
      notes.push('突破失败，修为跌回圆满五成');
    }

    /* the rules' clock: cultivation, recovery, pill toxin fading, lifespan */
    const retreat = clamp(Math.round(num(out.retreat)), 0, 10);
    const cultivate = retreat ? retreat : (num(out.cultivate) > 0 ? 1 : 0);
    const turns = Math.max(1, retreat);
    let gained = 0, retreatDone = 0;
    for (let i = 0; i < turns; i++){
      if (i > 0){
        st.turn++;
        coolPartners(st, notes);
        if (backlashRate(st)){
          const roll = d100(rng), rate = backlashRate(st);
          if (roll <= rate){
            st.backlashFails++; notes.push(`闭关第${i + 1}个月魂幡反噬（骰${roll}）`);
            st.pending.push(`闭关第${i + 1}个月发生魂幡反噬，连续第${st.backlashFails}次，闭关被迫中断${st.backlashFails >= 3 ? '，触发魂幡反噬结局' : '，下一段叙事须写出后果'}`);
          } else st.backlashFails = 0;
        }
        if (st.turn % 5 === 0 && partners(st).length){
          const risk = shuraRisk(st), roll = d100(rng);
          if (roll <= risk){ notes.push('闭关中修罗场'); st.pending.push(`闭关第${i + 1}个月修罗场检定触发（风险${risk}%，骰${roll}）：有道侣找上了门，闭关被迫中断`); }
        }
        if (st.pending.some(x => /闭关被迫中断/.test(x))){ st.days += (i + 1) * 30; retreatDone = i + 1; break; }
      }
      if (i < cultivate && st.hp > 0){
        const rr = realmOf(st);
        let g = (rr.rate[0] + rng() * (rr.rate[1] - rr.rate[0])) * (1 + artBonus(st)) * (st.tox >= 30 ? 0.8 : 1);
        if (st.banner) g += Math.min(10, Math.floor(st.souls / 10) * 0.5);
        st.xiu += g; gained += g;
      }
      if (st.hp > 0) st.hp += i < cultivate ? 15 : 5;
      if (/雪族/.test(st.sect) && st.hp > 0) st.hp += 5;
      st.mp += 20;
      if (tookPill && i === 0) st.noPill = 0;
      else if (++st.noPill >= 3){ st.noPill = 0; st.tox -= 2; }
    }
    if (gained) notes.push(`${retreat ? '闭关' + (retreatDone || retreat) + '个月' : '打坐'}修为+${r1(gained)}%`);
    if (!retreatDone) st.days += retreat ? retreat * 30 : clamp(Math.round(num(out.days)), 0, 3650);

    /* small stages advance by themselves; the last one waits for a breakthrough */
    while (st.xiu >= 100 && st.stage < 3){ st.xiu -= 100; st.stage++; notes.push(`进阶${realmText(st)}`); }
    if (st.xiu < 0){
      if (st.stage > 0 && st.xiu <= -50){ st.stage--; st.xiu += 100; notes.push(`境界跌落至${realmText(st)}`); }
      st.xiu = Math.max(0, st.xiu);
    }
    const cap = realmOf(st).sense;
    st.xiu = clamp(r1(st.xiu), 0, 100);
    st.hp = clamp(Math.round(st.hp), 0, 100);
    st.mp = clamp(Math.round(st.mp), 0, 100);
    st.tox = clamp(r1(st.tox), 0, 100);
    st.sense = clamp(Math.round(st.sense), 0, cap);

    if (turns === 1) coolPartners(st, notes);
    const names = Object.keys(st.npcs);
    if (names.length > 80){
      names.sort((a, b) => st.npcs[a].seen - st.npcs[b].seen).slice(0, names.length - 80)
        .forEach(k => { if (st.npcs[k].rel === '路人' || st.npcs[k].dead) delete st.npcs[k]; });
    }
    if (st.hp <= 0 && !st.ending) notes.push('气血归零');
    return {state: st, changes: diff(before, snapshot(st)), notes};
  }

  /* partners who are left alone too long cool off; under 20 they leave */
  function coolPartners(st, notes){
    Object.values(st.npcs).forEach(n => {
      if (n.dead || n.rel !== '道侣') return;
      if (st.turn - (n.coolAt || n.seen) >= 15){
        n.fav = Math.max(-100, n.fav - 10); n.coolAt = st.turn;
        st.pending.push(`道侣${n.name}已超过15回合未见面（上次第${n.seen}回合），好感降到${n.fav}`);
      }
      if (n.fav < 20){
        n.rel = '仇人';
        st.pending.push(`道侣${n.name}好感跌破20，道侣关系解除，记入结仇`);
        notes.push(`${n.name}离你而去`);
      }
    });
  }

  function snapshot(st){
    return {'修为':st.xiu,'气血':st.hp,'灵力':st.mp,'神识':st.sense,'业力':st.karma,'功德':st.merit,'丹毒':st.tox,'灵石':st.stones,'魂':st.souls,'贡献':st.contrib,'境界':realmText(st)};
  }
  function diff(a, b){
    const out = [];
    Object.keys(a).forEach(k => {
      if (k === '境界'){ if (a[k] !== b[k]) out.push({k, text: b[k]}); return; }
      const v = r1(b[k] - a[k]);
      if (v) out.push({k, v, text: k + (v > 0 ? '+' : '') + v + (['修为','气血','灵力','丹毒'].includes(k) ? '%' : '')});
    });
    return out;
  }

  /* What the model sees each turn. The state is the ledger; the model never has to remember numbers. */
  function brief(st, pre){
    const b = bannerOf(st), next = bannerNext(st), p = path(st);
    const ps = Object.values(st.npcs).filter(n => !n.dead).sort((x, y) => y.seen - x.seen).slice(0, 25)
      .map(n => `${n.name}｜${n.rel}｜好感${n.fav}｜${[n.realm, n.sect, n.trait].filter(Boolean).join('·')}｜${n.note}｜最近见面第${n.seen}回合`);
    const dead = Object.values(st.npcs).filter(n => n.dead).slice(-10).map(n => n.name);
    const lines = [
      '【当前档案】',
      `道号：${st.name || '未定'}｜境界：${realmText(st)}｜修为${st.xiu}%｜第${st.turn}回合｜已过${Math.floor(st.days / 365)}年${st.days % 365}天｜寿元余${lifeLeft(st)}年`,
      `气血${st.hp}%｜灵力${st.mp}%｜神识${st.sense}（上限${realmOf(st).sense}）｜丹毒${st.tox}%｜业力${st.karma}｜功德${st.merit}｜灵石${st.stones}`,
      `门派：${st.sect}${st.contrib ? '（贡献' + st.contrib + '）' : ''}｜功法：${st.art}${st.art2 ? '｜辅修：' + st.art2 : ''}｜位置：${st.place}｜状态：${st.status.join('、') || '无'}`,
      `魂幡：${b ? `${b.name}·${st.souls}魂${next ? '（' + next.name + '需' + next.souls + '魂' + (st.souls >= next.souls ? '，可升级' : '') + '）' : ''}` : '无'}｜天劫强度预估：${tribulation(st)}%｜悬赏：${st.bounty || '无'}`,
      `合欢：魅术${st.charm || '无'}｜双修${st.shuangxiu}次｜采补${st.caibu}次｜道侣${partners(st).length}人｜修罗场风险${shuraRisk(st)}%`,
      `道途：${p.name}（近10次主要选择 正${p.zheng} 魔${p.mo} 中${p.zhong}）`,
      `储物袋：${Object.entries(st.items).map(([k, v]) => v > 1 ? k + '×' + v : k).join('、') || '空'}`,
      `人物：\n${ps.join('\n') || '无'}${dead.length ? '\n已死：' + dead.join('、') : ''}`,
      `幡中有名之魂：${st.soulList.slice(-12).map(s => `${s.name}（${s.sect}，${s.cause}，遗言「${s.words}」）`).join('；') || '无'}`,
      '【编年】' + (st.log.slice(-40).map(l => `第${l.turn}回合 ${l.text}`).join('\n') || '刚在破庙醒来'),
      '【隐藏备忘】（只有你知道）' + (st.memo.join('\n') || '无'),
      `【隐藏设定】（只有你知道，不得直接说破）灵根：${st.secret.root}｜剑道资质：${st.secret.sword}｜身世真相：${st.secret.origin}（对应【伏笔长线】一）`,
      `【本回合程序判定】第${pre.turn}回合。骰子依次为：${pre.dice.join('、')}。` + (pre.notes.length ? '\n' + pre.notes.join('\n') : ''),
    ];
    return lines.join('\n');
  }

  const MARK = '===结算===';
  /* Split a reply into story and the JSON ledger; tolerate code fences and chatter around the JSON. */
  function parseReply(text){
    text = String(text || '');
    let i = text.indexOf(MARK);
    let story = i >= 0 ? text.slice(0, i) : text, tail = i >= 0 ? text.slice(i + MARK.length) : '';
    if (i < 0){
      const j = text.search(/```json|\{\s*"log"/);
      if (j >= 0){ story = text.slice(0, j); tail = text.slice(j); }
    }
    story = story.replace(/```[a-z]*\s*$/i, '').trim();
    let data = null;
    const a = tail.indexOf('{'), b = tail.lastIndexOf('}');
    if (a >= 0 && b > a){
      try { data = JSON.parse(tail.slice(a, b + 1)); } catch (e) { data = null; }
    }
    return {story, data};
  }
  /* While streaming, show only the story part. */
  function visibleStory(text){
    text = String(text || '');
    const i = text.indexOf(MARK);
    if (i >= 0) return text.slice(0, i);
    const j = text.search(/```json|\{\s*"log"/);
    if (j >= 0) return text.slice(0, j);
    // hide a half-written marker at the very end
    const k = text.lastIndexOf('=');
    return k >= 0 && text.length - k < MARK.length && /^=*[结算]*=*$/.test(text.slice(text.lastIndexOf('\n') + 1)) ? text.slice(0, text.lastIndexOf('\n') + 1) : text;
  }

  return {REALMS, STAGES, BANNERS, MARK, newGame, preTurn, settleTurn, brief, parseReply, visibleStory,
    realmText, lifeLeft, lifeMax, tribulation, backlashRate, shuraRisk, partners, path, bannerOf, bannerNext, artBonus};
});
