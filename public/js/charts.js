// Lightweight SVG/HTML charts that follow the theme tokens. No libraries, works offline.
//  - columnChart: vertical bars over time/hours, optional comparison series, hover tooltip
//  - hbarList:    ranked horizontal bars with values (top items)
//  - segmentBar:  one whole split into parts (payment mix) + legend with values
import { h, mount } from './ui.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function niceMax(max, ticks = 4) {
  if (max <= 0) return { top: ticks, step: 1 };
  const raw = max / ticks;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s * ticks >= max);
  return { top: step * ticks, step };
}

/** Rounded data-end, square at the baseline. */
function barPath(x, y, w, hgt) {
  if (hgt <= 0) return '';
  const r = Math.min(4, w / 2, hgt);
  return `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`;
}

/**
 * columnChart({ data: [{ label, value, title? }], compare?: [values], height, yFormat, tipFormat,
 *               series: [name, compareName?], labelEvery })
 */
export function columnChart(opts) {
  const { data, compare = null, height = 220, yFormat = String, tipFormat = String, series = ['Value'], labelEvery = 1 } = opts;
  const wrap = h('div', { class: 'chart' });
  if (compare) {
    wrap.append(h('div', { class: 'legend' },
      h('span', {}, h('i', { style: { background: 'var(--chart-main)' } }), series[0]),
      h('span', {}, h('i', { style: { background: 'var(--chart-compare)' } }), series[1]),
    ));
  }
  const holder = h('div', { style: { position: 'relative' } });
  const tip = h('div', { class: 'tooltip hidden' });
  holder.append(tip);
  wrap.append(holder);

  const draw = (width) => {
    if (width < 50) return;
    const padL = 46;
    const padR = 6;
    const padT = 10;
    const padB = 26;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;
    const max = Math.max(1, ...data.map((d) => d.value), ...(compare || []));
    const { top, step } = niceMax(max);
    const band = plotW / data.length;
    const pairs = compare ? 2 : 1;
    const barW = Math.max(2, Math.min(24, (band - 6) / pairs - (compare ? 1 : 0)));
    const y = (v) => padT + plotH - (v / top) * plotH;
    let svg = `<svg viewBox="0 0 ${width} ${height}" height="${height}" role="img">`;
    svg += '<g class="grid">';
    for (let v = 0; v <= top + 1e-9; v += step) svg += `<line x1="${padL}" x2="${width - padR}" y1="${y(v)}" y2="${y(v)}"/>`;
    svg += '</g><g class="axis">';
    for (let v = 0; v <= top + 1e-9; v += step) svg += `<text x="${padL - 8}" y="${y(v) + 4}" text-anchor="end">${esc(yFormat(v))}</text>`;
    data.forEach((d, i) => {
      if (i % labelEvery === 0) svg += `<text x="${padL + band * i + band / 2}" y="${height - 8}" text-anchor="middle">${esc(d.label)}</text>`;
    });
    svg += '</g>';
    data.forEach((d, i) => {
      const cx = padL + band * i + band / 2;
      if (compare) {
        const cv = compare[i] || 0;
        svg += `<path fill="var(--chart-compare)" d="${barPath(cx + 1, y(cv), barW, padT + plotH - y(cv))}"/>`;
        svg += `<path fill="var(--chart-main)" d="${barPath(cx - barW - 1, y(d.value), barW, padT + plotH - y(d.value))}"/>`;
      } else {
        svg += `<path fill="var(--chart-main)" d="${barPath(cx - barW / 2, y(d.value), barW, padT + plotH - y(d.value))}"/>`;
      }
    });
    svg += `<line class="baseline" x1="${padL}" x2="${width - padR}" y1="${padT + plotH}" y2="${padT + plotH}"/>`;
    data.forEach((_, i) => {
      svg += `<rect class="hit" data-i="${i}" x="${padL + band * i}" y="${padT}" width="${band}" height="${plotH}"/>`;
    });
    svg += '</svg>';
    for (const old of holder.querySelectorAll('svg')) old.remove();
    holder.insertAdjacentHTML('afterbegin', svg);
    holder.querySelector('svg').addEventListener('mousemove', (e) => {
      const i = e.target.dataset?.i;
      if (i === undefined) return tip.classList.add('hidden');
      const d = data[i];
      mount(tip,
        h('div', { class: 'tt-title' }, d.title || d.label),
        h('div', { class: 'tt-row' }, h('i', { style: { background: 'var(--chart-main)' } }), series[0], h('b', {}, tipFormat(d.value))),
        compare && h('div', { class: 'tt-row' }, h('i', { style: { background: 'var(--chart-compare)' } }), series[1], h('b', {}, tipFormat(compare[i] || 0))),
      );
      tip.style.left = `${padL + band * i + band / 2}px`;
      tip.style.top = `${Math.min(y(Math.max(d.value, compare?.[i] || 0)), padT + plotH - 10)}px`;
      tip.classList.remove('hidden');
    });
    holder.querySelector('svg').addEventListener('mouseleave', () => tip.classList.add('hidden'));
  };

  const ro = new ResizeObserver((entries) => draw(Math.floor(entries[0].contentRect.width)));
  ro.observe(holder);
  return wrap;
}

/** Small trend line (no axes). The last point gets an end dot. values: number[] */
export function sparkline(values, { width = 160, height = 44, title = '' } = {}) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'spark');
  svg.setAttribute('width', width);
  svg.setAttribute('height', height);
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('role', 'img');
  if (title) svg.setAttribute('aria-label', title);
  if (values.length < 2) return svg;
  const max = Math.max(1, ...values);
  const pad = 5;
  const x = (i) => pad + (i / (values.length - 1)) * (width - pad * 2);
  const y = (v) => height - pad - (v / max) * (height - pad * 2);
  const pts = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`);
  svg.innerHTML =
    `<path class="area" d="M${x(0)},${height - pad} L${pts.join(' L')} L${x(values.length - 1)},${height - pad} Z"/>` +
    `<path class="line" d="M${pts.join(' L')}"/>` +
    `<circle r="4" cx="${x(values.length - 1)}" cy="${y(values[values.length - 1])}"/>`;
  return svg;
}

/** items: [{ name, value, label }] — value drives the bar, label is printed. */
export function hbarList(items, { color = 'var(--chart-main)' } = {}) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return h('div', { class: 'hbar-list' },
    items.map((i) =>
      h('div', { class: 'hbar', title: `${i.name}: ${i.label}` },
        h('span', { class: 'name' }, i.name),
        h('span', { class: 'val' }, i.label),
        h('div', { class: 'track' }, h('div', { class: 'fill', style: { width: `${Math.max(2, (i.value / max) * 100)}%`, background: color } })),
      ),
    ),
  );
}

/** parts: [{ name, value, label, color }] — tall segmented bar plus a legend that carries every value. */
export function segmentBar(parts) {
  const total = parts.reduce((s, p) => s + p.value, 0) || 1;
  return h('div', {},
    h('div', { class: 'segbar', role: 'img', 'aria-label': parts.map((p) => `${p.name} ${Math.round((p.value / total) * 100)}%`).join(', ') },
      parts.filter((p) => p.value > 0).map((p) => {
        const pct = Math.round((p.value / total) * 100);
        return h('div', { style: { flex: `${p.value} 1 0`, background: p.color, color: p.ink || '#fff' }, title: `${p.name}: ${p.label} (${pct}%)` }, pct >= 12 ? `${pct}%` : '');
      }),
    ),
    h('div', { class: 'seg-legend' },
      parts.map((p) => [
        h('span', { class: 'k' }, h('i', { style: { background: p.color } }), p.name),
        h('span', { class: 'v muted' }, `${Math.round((p.value / total) * 100)}%`),
        h('span', { class: 'v' }, p.label),
      ]),
    ),
  );
}
