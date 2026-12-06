// GPU dashboards share one visual vocabulary. Values always come from the current sample.
function obsNumber(value, digits = 0, unit = "") {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  return Number(value).toLocaleString("en-US", { maximumFractionDigits: digits }) + unit;
}
function obsPercent(value, kind = "") {
  const known = value != null && Number.isFinite(Number(value));
  const width = known ? Math.min(100, Math.max(0, value)) : 0;
  return `<span class="obs-percent ${kind}${known ? "" : " unknown"}" aria-hidden="true"><span style="width:${width}%"></span></span>`;
}
function capacityHero(label, count, unit, groups, note = "") {
  // The solid sections share a common scale. Missing observations have their own patterned section.
  const total = groups.reduce((sum, group) => sum + (group.count ?? 0), 0);
  const sections = groups.filter(group => group.count > 0).map(group =>
    `<i class="${group.tone}" style="flex-grow:${Number(group.count)}"></i>`).join("");
  const legend = groups.filter(group => group.tone !== "unknown" || group.count > 0).map(group =>
    `<span><i class="${group.tone}"></i>${group.label} <b>${obsNumber(group.count)}</b></span>`).join("");
  return `<section class="capacity-hero">
    <h2>${label}</h2><div class="capacity-value"><strong>${obsNumber(count)}</strong><span>${unit}</span></div>
    <div class="capacity-bar ${total ? "" : "no-data"}" aria-hidden="true">${sections}</div>
    <div class="capacity-key">${legend}</div>${note ? `<p>${escapeHtml(note)}</p>` : ""}</section>`;
}
function gpuFacts(rows) {
  return `<dl class="device-facts">${rows.map(([label, value]) =>
    `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value == null || value === "" ? "—" : String(value))}</dd></div>`).join("")}</dl>`;
}
function gpuTrend(samples, key, maximum, label) {
  const series = samples.filter(item => Number.isFinite(Date.parse(item.at)) && item[key] != null);
  if (series.length < 2) return '<p class="monitor-empty">取得两次有效采样后显示趋势。</p>';
  const start = Date.parse(series[0].at), end = Date.parse(series.at(-1).at);
  if (end <= start) return '<p class="monitor-empty">等待下一次采样。</p>';
  const max = Math.max(1, maximum || 0, ...series.map(item => item[key]));
  const points = series.map(item => [8 + 384 * (Date.parse(item.at) - start) / (end - start), 65 - 54 * item[key] / max]);
  const line = points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`).join(" ");
  const last = points.at(-1);
  const description = `${label}，${gpuFormatTime(series[0].at)} 至 ${gpuFormatTime(series.at(-1).at)}，最近 ${series.at(-1)[key]} 张`;
  return `<figure class="gpu-history"><svg viewBox="0 0 400 74" role="img" aria-label="${escapeAttribute(description)}">
    <path class="chart-rule" d="M8 11H392 M8 38H392 M8 65H392"/><path class="chart-fill" d="${line} L392 65 H8 Z"/>
    <path class="chart-stroke" d="${line}"/><circle cx="${last[0]}" cy="${last[1]}" r="3.5"/></svg>
    <figcaption><time>${gpuFormatTime(series[0].at)}</time><span>最近 ${series.length} 次采样</span><time>${gpuFormatTime(series.at(-1).at)}</time></figcaption></figure>`;
}
function monitorDisclosure(key, name, body, extra = "") {
  return `<details class="monitor-disclosure" data-ui-key="${escapeAttribute(key)}"><summary>${name}${extra ? `<small>${extra}</small>` : ""}${icon("chevron-right")}</summary><div class="monitor-disclosure-body">${body}</div></details>`;
}
function monitorSample(label, tone = "") {
  return `<span class="monitor-sample ${tone}" role="status"><i></i>${escapeHtml(label)}</span>`;
}
