'use strict';

/* ─── Constants ─────────────────────────────────────────────── */

const ESPN_API = 'https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/scoreboard';
const MML_URL  = 'https://www.ncaa.com/march-madness-live/watch';

// Best free watch links per broadcast network
const NET_LINKS = {
  CBS:    { label: 'Watch on CBS', url: 'https://www.cbssports.com/live/' },
  TBS:    { label: 'Watch on TBS', url: 'https://www.tbs.com/watchtbs' },
  TNT:    { label: 'Watch on TNT', url: 'https://www.tntdrama.com/watchtnt' },
  TRUTV:  { label: 'Watch on truTV', url: 'https://www.trutv.com/watchtrutv' },
  TRUTV2: { label: 'Watch on truTV', url: 'https://www.trutv.com/watchtrutv' },
};

function netKey(n) {
  return (n || '').toUpperCase().replace(/\s+/g, '').replace('TRUTV', 'TRUTV');
}

/* ─── State ─────────────────────────────────────────────────── */

let games       = [];          // parsed game objects
let maxSlots    = 1;           // 1 | 2 | 4
let slots       = [null, null, null, null];  // gameId or null
let activeFilter = 'all';
let customUrls  = {};          // { gameId: embedUrl }
let refreshTimer = null;

/* ─── DOM refs ──────────────────────────────────────────────── */

const $gamesList   = document.getElementById('gamesList');
const $viewerGrid  = document.getElementById('viewerGrid');
const $lastUpdated = document.getElementById('lastUpdated');
const $liveDot     = document.getElementById('liveDot');

/* ─── Boot ──────────────────────────────────────────────────── */

document.addEventListener('DOMContentLoaded', () => {
  setupLayoutButtons();
  setupFilterButtons();
  fetchGames();
  refreshTimer = setInterval(fetchGames, 30_000);
  renderViewer(); // show empty slots immediately

  // Event delegation for viewer action buttons (avoids inline onclick handlers)
  $viewerGrid.addEventListener('click', e => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'remove-slot') {
      const idx = parseInt(btn.dataset.slot, 10);
      if (!isNaN(idx)) removeSlot(idx);
    } else if (action === 'apply-embed') {
      const gameId = btn.dataset.gameId;
      if (gameId) applyEmbed(gameId);
    } else if (action === 'clear-embed') {
      const gameId = btn.dataset.gameId;
      if (gameId) clearCustomUrl(gameId);
    }
  });
});

/* ─── Layout buttons ────────────────────────────────────────── */

function setupLayoutButtons() {
  document.querySelectorAll('.layout-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.layout-btn').forEach(b => {
        b.classList.remove('active');
        b.setAttribute('aria-pressed', 'false');
      });
      btn.classList.add('active');
      btn.setAttribute('aria-pressed', 'true');
      maxSlots = parseInt(btn.dataset.slots, 10);

      // Clear slots beyond new max
      for (let i = maxSlots; i < 4; i++) slots[i] = null;

      $viewerGrid.className = `viewer-grid slots-${maxSlots}`;
      renderViewer();
      renderGamesList();
    });
  });
}

/* ─── Filter buttons ────────────────────────────────────────── */

function setupFilterButtons() {
  document.querySelectorAll('.filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      activeFilter = btn.dataset.filter;
      renderGamesList();
    });
  });
}

/* ─── Fetch & parse ─────────────────────────────────────────── */

async function fetchGames() {
  try {
    const url = `${ESPN_API}?groups=100&limit=64`;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    const parsed = parseGames(data);
    // Only replace if we actually got data
    if (parsed.length > 0) games = parsed;

    const now = new Date();
    const time = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    $lastUpdated.textContent = `Updated ${time}`;
    $liveDot.classList.toggle('pulsing', games.some(g => g.state === 'live'));

    renderGamesList();

    // Only re-render viewer if user isn't typing in an embed input
    const focused = document.activeElement;
    const userInViewer = focused && $viewerGrid.contains(focused) && focused.tagName === 'INPUT';
    if (!userInViewer) renderViewer();
  } catch (err) {
    console.error('Fetch error:', err);
    $lastUpdated.textContent = 'Error';
    if (games.length === 0) {
      $gamesList.innerHTML = `
        <div class="list-error">
          Couldn't load the schedule.<br>
          Check your connection and reload.<br><br>
          <a href="${MML_URL}" target="_blank" rel="noopener">Open March Madness Live →</a>
        </div>`;
    }
  }
}

function parseGames(data) {
  const events = Array.isArray(data.events) ? data.events : [];

  return events
    .map(ev => {
      const comp   = ev.competitions?.[0] ?? {};
      const teams  = comp.competitors ?? [];
      const home   = teams.find(t => t.homeAway === 'home') ?? teams[0] ?? {};
      const away   = teams.find(t => t.homeAway === 'away') ?? teams[1] ?? {};
      const status = ev.status ?? {};
      const stType = status.type?.name ?? '';

      let state = 'upcoming';
      if (stType === 'STATUS_IN_PROGRESS' || stType === 'STATUS_HALFTIME') state = 'live';
      else if (stType === 'STATUS_FINAL' || stType === 'STATUS_FORFEIT') state = 'final';

      const broadcasts = comp.broadcasts ?? [];
      const networkRaw = broadcasts[0]?.names?.[0] ?? broadcasts[0]?.market ?? '';
      const network    = normalizeNetwork(networkRaw);

      const homeScore = parseInt(home.score ?? '0', 10) || 0;
      const awayScore = parseInt(away.score ?? '0', 10) || 0;

      const notes    = comp.notes ?? [];
      const roundStr = notes.find(n => n.type === 'event')?.headline ?? ev.season?.slug ?? '';

      const period = status.period ?? 0;
      let clockStr = '';
      if (state === 'live') {
        if (status.type?.shortDetail) {
          clockStr = status.type.shortDetail; // e.g. "12:34 - 2nd"
        } else {
          const half = period === 1 ? '1st Half' : period === 2 ? '2nd Half' : period > 2 ? `OT${period - 2}` : '';
          clockStr = [status.displayClock, half].filter(Boolean).join(' · ');
        }
      }

      return {
        id: ev.id,
        date: ev.date,
        state,
        clockStr,
        statusDetail: status.type?.shortDetail ?? '',
        network,
        round: cleanRound(roundStr),
        home: buildTeam(home),
        away: buildTeam(away),
        venue: comp.venue?.fullName ?? '',
        displayTime: fmtTime(ev.date),
        displayDate: fmtDate(ev.date),
      };
    })
    .sort((a, b) => {
      const order = { live: 0, upcoming: 1, final: 2 };
      const diff = (order[a.state] ?? 3) - (order[b.state] ?? 3);
      if (diff !== 0) return diff;
      return new Date(a.date) - new Date(b.date);
    });
}

function buildTeam(comp) {
  return {
    id:     comp.team?.id ?? '',
    name:   comp.team?.displayName ?? 'TBD',
    abbr:   comp.team?.abbreviation ?? 'TBD',
    logo:   comp.team?.logo ?? '',
    color:  comp.team?.color ?? '',
    seed:   comp.curatedRank?.current ?? comp.rank ?? '',
    score:  parseInt(comp.score ?? '0', 10) || 0,
    record: comp.records?.[0]?.summary ?? '',
  };
}

function normalizeNetwork(raw) {
  const map = {
    'CBS': 'CBS', 'TBS': 'TBS', 'TNT': 'TNT',
    'TRUTV': 'TRUTV', 'TRUTV2': 'TRUTV',
    'TRU': 'TRUTV', 'TRUT': 'TRUTV',
  };
  const k = (raw || '').toUpperCase().replace(/\s/g, '').replace('TRUTV', 'TRUTV');
  return map[k] || raw || '';
}

function cleanRound(str) {
  if (!str) return '';
  return str
    .replace(/-/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase())
    .replace('Ncaa ', '')
    .replace('Mens-college-basketball', '')
    .trim();
}

function fmtTime(isoDate) {
  if (!isoDate) return '';
  try {
    return new Date(isoDate).toLocaleTimeString([], {
      hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
    });
  } catch { return ''; }
}

function fmtDate(isoDate) {
  if (!isoDate) return '';
  try {
    return new Date(isoDate).toLocaleDateString([], { month: 'short', day: 'numeric' });
  } catch { return ''; }
}

/* ─── Game list rendering ───────────────────────────────────── */

function filteredGames() {
  const today = new Date().toDateString();
  switch (activeFilter) {
    case 'live':  return games.filter(g => g.state === 'live');
    case 'today': return games.filter(g => new Date(g.date).toDateString() === today);
    default:      return games;
  }
}

function renderGamesList() {
  const list = filteredGames();

  if (list.length === 0) {
    const msg = activeFilter === 'live'
      ? 'No games live right now.'
      : activeFilter === 'today'
        ? 'No games scheduled for today.'
        : 'No tournament games found.';
    $gamesList.innerHTML = `<div class="list-empty">${msg}</div>`;
    return;
  }

  // Group by round
  const groups = {};
  for (const g of list) {
    const key = g.round || 'NCAA Tournament';
    (groups[key] = groups[key] || []).push(g);
  }

  let html = '';
  for (const [round, rGames] of Object.entries(groups)) {
    html += `<div class="round-section">
      <div class="round-heading">${esc(round)}</div>
      ${rGames.map(g => gameCardHTML(g)).join('')}
    </div>`;
  }

  $gamesList.innerHTML = html;

  $gamesList.querySelectorAll('.game-card').forEach(card => {
    card.addEventListener('click', () => toggleSlot(card.dataset.gameId));
  });
}

function gameCardHTML(game) {
  const slotIdx = slots.findIndex(s => s === game.id);
  const inSlot  = slotIdx !== -1;

  const badgeClass = game.state;
  const badgeText  = game.state === 'live' ? '● LIVE' : game.state === 'final' ? 'FINAL' : 'UPCOMING';

  const homeLeading = game.home.score > game.away.score;
  const awayLeading = game.away.score > game.home.score;
  const showScore   = game.state !== 'upcoming';

  const homeScoreClass = showScore ? (homeLeading ? 'leader' : 'trailer') : '';
  const awayScoreClass = showScore ? (awayLeading ? 'leader' : 'trailer') : '';

  const networkBadge = game.network
    ? `<span class="card-network">${esc(displayNetwork(game.network))}</span>` : '';

  const slotBadge = inSlot
    ? `<div class="slot-badge">${slotIdx + 1}</div>` : '';

  const metaParts = [];
  if (game.state === 'live' && game.clockStr) metaParts.push(game.clockStr);
  else if (game.state === 'final') metaParts.push('Final');
  else metaParts.push(game.displayTime || game.displayDate);
  if (game.network) metaParts.push(displayNetwork(game.network));

  return `
    <div class="game-card${inSlot ? ' selected' : ''}${game.state === 'live' ? ' is-live' : ''}"
         data-game-id="${esc(game.id)}">
      ${slotBadge}
      <div class="card-top">
        <span class="status-badge ${badgeClass}">${badgeText}</span>
        ${networkBadge}
      </div>
      <div class="card-teams">
        <div class="card-team">
          <span class="team-seed">${esc(String(game.away.seed || ''))}</span>
          <div class="team-logo-wrap">${logoHTML(game.away, 'sm')}</div>
          <span class="team-name-txt">${esc(game.away.name)}</span>
          <span class="team-score ${awayScoreClass}">${showScore ? game.away.score : ''}</span>
        </div>
        <div class="card-team">
          <span class="team-seed">${esc(String(game.home.seed || ''))}</span>
          <div class="team-logo-wrap">${logoHTML(game.home, 'sm')}</div>
          <span class="team-name-txt">${esc(game.home.name)}</span>
          <span class="team-score ${homeScoreClass}">${showScore ? game.home.score : ''}</span>
        </div>
      </div>
      <div class="card-meta">${esc(metaParts.join(' · '))}</div>
    </div>`;
}

/* ─── Viewer rendering ──────────────────────────────────────── */

function renderViewer() {
  const visible = slots.slice(0, maxSlots);

  $viewerGrid.innerHTML = visible.map((gameId, idx) => {
    if (!gameId) return slotEmptyHTML();
    const game = games.find(g => g.id === gameId);
    if (!game) return slotEmptyHTML();
    return slotPanelHTML(game, idx);
  }).join('');
}

function slotEmptyHTML() {
  return `
    <div class="slot-empty">
      <div class="slot-empty-icon">🏀</div>
      <div class="slot-empty-text">Select a game<br>from the sidebar</div>
    </div>`;
}

function slotPanelHTML(game, idx) {
  const custom = customUrls[game.id];

  const headerScore  = game.state !== 'upcoming'
    ? `<span class="panel-live-score">${game.away.score}–${game.home.score}</span>` : '';
  const headerClock  = game.state === 'live' && game.clockStr
    ? `<span class="panel-live-clock">${esc(game.clockStr)}</span>` : '';

  const innerContent = custom
    ? streamHTML(custom, game.id, idx)
    : scoreboardHTML(game, idx);

  return `
    <div class="slot-panel">
      <div class="panel-head">
        <div class="panel-matchup">
          <span class="panel-abbr">${esc(game.away.abbr)}</span>
          <span class="panel-sep">vs</span>
          <span class="panel-abbr">${esc(game.home.abbr)}</span>
          ${headerScore}
          ${headerClock}
        </div>
        <button class="panel-close-btn" data-action="remove-slot" data-slot="${idx}" title="Close" aria-label="Close panel">
          <svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      ${innerContent}
    </div>`;
}

function streamHTML(embedUrl, gameId, idx) {
  return `
    <div class="stream-wrap">
      <iframe class="stream-frame"
        src="${esc(embedUrl)}"
        allowfullscreen
        allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-presentation"
        loading="lazy">
      </iframe>
    </div>
    <div style="padding:6px 12px; border-top:1px solid var(--border); flex-shrink:0; display:flex; align-items:center; justify-content:space-between; gap:8px;">
      <span style="font-size:11px;color:var(--txt2)">Custom stream active</span>
      <button class="clear-embed-btn" data-action="clear-embed" data-game-id="${esc(gameId)}">✕ Remove</button>
    </div>`;
}

function scoreboardHTML(game, idx) {
  const isLive   = game.state === 'live';
  const isFinal  = game.state === 'final';
  const showScore = isLive || isFinal;

  const homeLeading = game.home.score > game.away.score;
  const awayLeading = game.away.score > game.home.score;

  const homeScoreClass = showScore ? (homeLeading ? 'leader' : 'trailer') : 'neutral';
  const awayScoreClass = showScore ? (awayLeading ? 'leader' : 'trailer') : 'neutral';

  const badgeText = isLive ? '● LIVE' : isFinal ? 'FINAL' : 'UPCOMING';
  const netInfo   = NET_LINKS[game.network] ?? NET_LINKS[netKey(game.network)];
  const watchUrl  = netInfo?.url ?? MML_URL;
  const watchLabel = netInfo?.label ?? 'Watch Live';

  const networkLinks = buildNetworkLinks(game.network);

  return `
    <div class="panel-body">
      <div class="scoreboard">
        <div class="sb-header">
          <span class="sb-badge ${game.state}">${badgeText}</span>
          ${isLive && game.clockStr ? `<span class="sb-clock">${esc(game.clockStr)}</span>` : ''}
          ${!isLive && !isFinal    ? `<span class="sb-clock">${esc(game.displayTime || game.displayDate)}</span>` : ''}
        </div>
        <div class="sb-teams">
          <div class="sb-team">
            <span class="sb-seed">${esc(String(game.away.seed || ''))}</span>
            <div class="sb-logo-wrap">${logoHTML(game.away, 'lg')}</div>
            <span class="sb-name">${esc(game.away.name)}</span>
            ${game.away.record ? `<span class="sb-record">${esc(game.away.record)}</span>` : ''}
            <span class="sb-score ${awayScoreClass}">${showScore ? game.away.score : ''}</span>
          </div>
          <div class="sb-divider"></div>
          <div class="sb-team">
            <span class="sb-seed">${esc(String(game.home.seed || ''))}</span>
            <div class="sb-logo-wrap">${logoHTML(game.home, 'lg')}</div>
            <span class="sb-name">${esc(game.home.name)}</span>
            ${game.home.record ? `<span class="sb-record">${esc(game.home.record)}</span>` : ''}
            <span class="sb-score ${homeScoreClass}">${showScore ? game.home.score : ''}</span>
          </div>
        </div>
      </div>

      <div class="watch-section">
        <a class="watch-primary" href="${esc(watchUrl)}" target="_blank" rel="noopener">
          <svg viewBox="0 0 24 24"><path d="M5 3l14 9-14 9V3z"/></svg>
          ${esc(watchLabel)}
        </a>
        <div class="watch-links">
          <a class="watch-link" href="${esc(MML_URL)}" target="_blank" rel="noopener">March Madness Live</a>
          ${networkLinks}
        </div>
      </div>

      <div class="embed-section">
        <div class="embed-label">Paste a YouTube or Twitch URL to embed here</div>
        <div class="embed-row">
          <input
            class="embed-input"
            type="url"
            id="embed-input-${esc(game.id)}"
            placeholder="https://youtube.com/watch?v=…"
          >
          <button class="embed-btn" data-action="apply-embed" data-game-id="${esc(game.id)}">Embed</button>
        </div>
      </div>
    </div>`;
}

function buildNetworkLinks(network) {
  const seen = new Set();
  const links = [];

  // Add the game's own network link
  const nk = netKey(network);
  const ni = NET_LINKS[nk] ?? NET_LINKS[network];
  if (ni && ni.url !== MML_URL) {
    seen.add(ni.url);
    links.push(`<a class="watch-link" href="${esc(ni.url)}" target="_blank" rel="noopener">${esc(ni.label)}</a>`);
  }

  // Always offer all 4 networks since the tournament spans all of them
  for (const [k, info] of Object.entries(NET_LINKS)) {
    if (!seen.has(info.url)) {
      seen.add(info.url);
      links.push(`<a class="watch-link" href="${esc(info.url)}" target="_blank" rel="noopener">${esc(info.label)}</a>`);
    }
  }

  return links.slice(0, 4).join('');
}

/* ─── Slot management ───────────────────────────────────────── */

function toggleSlot(gameId) {
  const existing = slots.findIndex(s => s === gameId);
  if (existing !== -1) {
    slots[existing] = null;
  } else {
    let empty = slots.findIndex((s, i) => s === null && i < maxSlots);
    if (empty === -1) empty = maxSlots - 1; // replace last slot
    slots[empty] = gameId;
  }
  renderViewer();
  renderGamesList();
}

function removeSlot(idx) {
  slots[idx] = null;
  renderViewer();
  renderGamesList();
}

/* ─── Custom embed ──────────────────────────────────────────── */

function applyEmbed(gameId) {
  const input = document.getElementById(`embed-input-${gameId}`);
  if (!input) return;

  const raw = input.value.trim();
  if (!raw) return;

  const embed = toEmbedUrl(raw);
  if (embed) {
    customUrls[gameId] = embed;
    renderViewer();
  } else {
    input.classList.add('error');
    // Store element ref before timeout to avoid stale closure issues
    const el = input;
    setTimeout(() => el.classList.remove('error'), 2000);
  }
}

function clearCustomUrl(gameId) {
  delete customUrls[gameId];
  renderViewer();
}


function toEmbedUrl(url) {
  try {
    const u = new URL(url);

    // YouTube watch — convert to embed
    if (u.hostname.includes('youtube.com') && u.pathname === '/watch') {
      const v = u.searchParams.get('v');
      if (v) return `https://www.youtube.com/embed/${v}?autoplay=1&rel=0`;
    }

    // YouTube short — youtu.be/ID
    if (u.hostname === 'youtu.be') {
      const v = u.pathname.slice(1).split('?')[0];
      if (v) return `https://www.youtube.com/embed/${v}?autoplay=1&rel=0`;
    }

    // YouTube already an embed URL
    if (u.hostname.includes('youtube.com') && u.pathname.startsWith('/embed/')) {
      return url;
    }

    // YouTube live (/@channel/live or /live/ID)
    if (u.hostname.includes('youtube.com') && (u.pathname.includes('/live') || u.searchParams.has('v'))) {
      const v = u.searchParams.get('v');
      if (v) return `https://www.youtube.com/embed/${v}?autoplay=1&rel=0`;
      // Can't reliably embed a channel live page directly, return as-is and let iframe try
      return url;
    }

    // Twitch channel — convert to embed player
    if (u.hostname.includes('twitch.tv')) {
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length === 1) {
        const ch = parts[0];
        const parent = location.hostname || 'localhost';
        return `https://player.twitch.tv/?channel=${ch}&parent=${parent}&autoplay=true`;
      }
      // Twitch clip / video
      if (parts[0] === 'videos' && parts[1]) {
        const parent = location.hostname || 'localhost';
        return `https://player.twitch.tv/?video=${parts[1]}&parent=${parent}&autoplay=true`;
      }
    }

    // Already looks like an embed URL (https://...)
    if (url.startsWith('https://')) return url;

    return null;
  } catch {
    return null;
  }
}

/* ─── Helpers ───────────────────────────────────────────────── */

function logoHTML(team, size) {
  const initCls  = size === 'lg' ? 'sb-initials' : 'team-initials';
  const initials = esc(team.abbr.slice(0, 3));
  if (team.logo) {
    // Render initials underneath; img hides itself on error (no innerHTML manipulation)
    return `
      <div class="logo-stack">
        <div class="${initCls}">${initials}</div>
        <img
          src="${esc(team.logo)}"
          alt=""
          loading="lazy"
          class="logo-img${size === 'lg' ? ' lg' : ''}"
          onerror="this.style.display='none'"
        >
      </div>`;
  }
  return `<div class="${initCls}">${initials}</div>`;
}

function displayNetwork(raw) {
  const map = { TRUTV: 'truTV', TBS: 'TBS', TNT: 'TNT', CBS: 'CBS' };
  return map[netKey(raw)] || raw;
}

function esc(str) {
  const s = String(str ?? '');
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
