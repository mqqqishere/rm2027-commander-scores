'use strict';

(() => {
  const issuesUrl = document.querySelector('[data-issues]').href;
  const element = id => document.getElementById(id);
  const dateFormat = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  const results = { win: '胜', draw: '平', loss: '负' };
  const viewButtons = { best: element('best'), all: element('all') };
  let activeView = 'best';
  let snapshot = null;
  let loading = false;
  let failure = false;

  function formatTime(value) {
    return dateFormat.format(new Date(value));
  }

  function issueNumber(issue) {
    const parts = String(issue).split('/');
    return Number(parts[parts.length - 1]);
  }

  function bySubmission(a, b) {
    return Date.parse(a.submittedAt) - Date.parse(b.submittedAt) || issueNumber(a.issue) - issueNumber(b.issue);
  }

  function bestByAccount(records) {
    const byLogin = new Map();
    for (const entry of records) {
      const id = entry.login.toLowerCase();
      const previous = byLogin.get(id);
      if (!previous || entry.score > previous.score ||
          (entry.score === previous.score && bySubmission(entry, previous) < 0)) {
        byLogin.set(id, entry);
      }
    }
    return [...byLogin.values()].sort((a, b) => b.score - a.score || bySubmission(a, b));
  }

  function cell(row, name, value) {
    const item = row.insertCell();
    item.className = name;
    if (value != null) item.textContent = value;
    return item;
  }

  function link(parent, url, text) {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.textContent = text;
    parent.append(anchor);
    return anchor;
  }

  function appendRow(body, entry, rank) {
    const row = document.createElement('tr');
    if (activeView === 'best' && rank === 1) row.className = 'first';
    cell(row, 'rank', rank);
    const account = cell(row, 'account');
    link(account, 'https://github.com/' + encodeURIComponent(entry.login), entry.login);
    const result = results[entry.result];
    if (result) {
      const label = document.createElement('small');
      label.className = 'result';
      label.textContent = result;
      label.title = '本场赛果';
      account.append(label);
    }
    cell(row, 'score', entry.score);
    const time = document.createElement('time');
    time.dateTime = entry.submittedAt;
    time.title = '北京时间';
    time.textContent = formatTime(entry.submittedAt);
    cell(row, 'when').append(time);
    const number = issueNumber(entry.issue);
    const record = link(cell(row, 'record'), issuesUrl + '/' + number, '#' + number);
    record.setAttribute('aria-label', '查看 ' + entry.login + ' 的第 ' + number + ' 条 Issue 记录');
    body.append(row);
  }

  function showState(title, message, retry = false) {
    element('state').hidden = false;
    element('state-title').textContent = title;
    element('state-message').textContent = message;
    element('retry').hidden = !retry;
  }

  function render() {
    const isBest = activeView === 'best';
    const latestView = viewButtons[activeView].textContent;
    for (const [key, button] of Object.entries(viewButtons)) {
      button.setAttribute('aria-pressed', String(key === activeView));
    }
    element('caption').textContent = latestView;
    element('ordinal').textContent = isBest ? '排名' : '序号';
    element('ordering').textContent = isBest
      ? '同分并列，先提交的记录排在前面。'
      : '按提交时间从新到旧排列。时间为北京时间。';
    element('refresh').disabled = loading;
    element('retry').disabled = loading;
    element('refresh').textContent = loading ? '读取中…' : '刷新';
    if (!snapshot) {
      element('scores').hidden = true;
      if (failure) showState('成绩读取失败', '请检查网络后重试，或从页面顶部查看 GitHub 记录。', true);
      else showState('正在读取成绩…', '');
      return;
    }

    const best = bestByAccount(snapshot.records);
    const entries = isBest ? best : [...snapshot.records].sort((a, b) => bySubmission(b, a));
    element('counts').textContent = best.length + ' 位指挥手 · ' + snapshot.records.length + ' 场';
    const statuses = [];
    if (failure) statuses.push('刷新失败，显示上次读取的成绩');
    else if (snapshot.cached) statuses.push('显示缓存成绩');
    if (snapshot.updatedAt) statuses.push('更新于 ' + formatTime(snapshot.updatedAt) + '（北京时间）');
    element('updated').textContent = statuses.join(' · ');
    element('scores').hidden = entries.length === 0;
    if (entries.length === 0) {
      showState('还没有成绩', '打完一场训练，在赛后复盘提交，就能留下第一条记录。');
      return;
    }
    element('state').hidden = true;
    let rank = 0;
    const body = document.createDocumentFragment();
    entries.forEach((entry, index) => {
      if (!isBest || !index || entry.score !== entries[index - 1].score) rank = index + 1;
      appendRow(body, entry, rank);
    });
    element('rows').replaceChildren(body);
  }

  async function read(refresh) {
    if (loading) return;
    loading = true;
    failure = false;
    render();
    try {
      const data = await window.ScoreStore.load({ refresh });
      if (!data || data.version !== 1 || !Array.isArray(data.records)) throw new Error('成绩格式有误');
      snapshot = data;
    } catch {
      failure = true;
    } finally {
      loading = false;
      render();
    }
  }

  for (const [key, button] of Object.entries(viewButtons)) {
    button.addEventListener('click', () => { activeView = key; render(); });
  }
  element('retry').addEventListener('click', () => read(true));
  element('refresh').addEventListener('click', () => read(true));
  read(false);
})();
