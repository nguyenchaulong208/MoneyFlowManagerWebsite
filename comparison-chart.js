(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.FinanceComparisonChart = api;
})(typeof globalThis === 'undefined' ? this : globalThis, function () {
  const metrics = [
    { key: 'income', label: 'Thu nhập' },
    { key: 'expense', label: 'Chi tiêu' },
    { key: 'net', label: 'Dòng tiền ròng' },
  ];

  function compactCurrency(value) {
    const absolute = Math.abs(value);
    if (absolute >= 1_000_000_000) {
      return `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 }).format(value / 1_000_000_000)} tỷ`;
    }
    if (absolute >= 1_000_000) {
      return `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 }).format(value / 1_000_000)} tr`;
    }
    if (absolute >= 1_000) {
      return `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 }).format(value / 1_000)} N`;
    }
    return new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 }).format(value);
  }

  function signedCurrency(value, formatMoney) {
    return `${value > 0 ? '+' : value < 0 ? '−' : ''}${formatMoney(Math.abs(value))}`;
  }

  function niceStep(range) {
    const rough = range / 4;
    const power = 10 ** Math.floor(Math.log10(rough));
    const fraction = rough / power;
    return (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * power;
  }

  function render({ current, previous, currentLabel, previousLabel, available, formatMoney }) {
    if (typeof formatMoney !== 'function') throw new TypeError('formatMoney is required');
    if (!current) {
      return '<p class="comparison-empty" role="status">Chưa có dữ liệu thu chi cho kỳ này.</p>';
    }

    const hasComparison = Boolean(available && previous);
    const periods = hasComparison
      ? [{ data: previous, label: previousLabel, key: 'previous' }, { data: current, label: currentLabel, key: 'current' }]
      : [{ data: current, label: currentLabel, key: 'current' }];
    const values = metrics.flatMap(({ key }) => periods.map(({ data }) => data[key]));
    if (!values.every(Number.isFinite)) throw new TypeError('Comparison chart values must be finite numbers');
    const hasActivity = periods.some(({ data }) => data.income !== 0 || data.expense !== 0);
    let minValue = Math.min(0, ...values);
    let maxValue = Math.max(0, ...values);
    const allZero = minValue === maxValue;
    let ticks = [0];
    if (allZero) {
      maxValue = 1;
    } else {
      const step = niceStep(maxValue - minValue);
      minValue = Math.floor(minValue / step) * step;
      maxValue = Math.ceil(maxValue / step) * step;
      ticks = [];
      for (let tick = minValue; tick <= maxValue + step / 1000; tick += step) ticks.push(tick);
    }

    const plot = { top: 18, bottom: 176, left: 56, right: 352 };
    const y = (value) => plot.top + ((maxValue - value) / (maxValue - minValue)) * (plot.bottom - plot.top);
    const zeroY = y(0);
    const grid = ticks.map((tick) => {
      const position = y(tick);
      return `<line x1="${plot.left}" y1="${position}" x2="${plot.right}" y2="${position}" class="${tick === 0 ? 'comparison-zero-line' : 'comparison-grid-line'}"/><text x="${plot.left - 7}" y="${position + 4}" text-anchor="end" class="comparison-axis-label">${compactCurrency(tick)}</text>`;
    }).join('');
    const groupCenters = [112, 208, 304];
    const bars = metrics.map((metric, index) => {
      const valuesForMetric = periods.map(({ data, key }, periodIndex) => ({
        amount: data[metric.key],
        period: key,
        x: hasComparison ? groupCenters[index] + (periodIndex === 0 ? -25 : 3) : groupCenters[index] - 10,
      }));
      return valuesForMetric.map(({ amount, period, x }) => {
        const valueY = y(amount);
        const top = Math.min(zeroY, valueY);
        const height = Math.abs(zeroY - valueY);
        const shape = height < 1
          ? `<circle cx="${x + 10}" cy="${zeroY}" r="3" class="comparison-zero-point comparison-${period}"/>`
          : `<rect x="${x}" y="${top}" width="20" height="${height}" rx="3" class="comparison-bar comparison-${period}"/>`;
        return `<g aria-hidden="true">${shape}</g>`;
      }).join('');
    }).join('');
    const xLabels = metrics.map((metric, index) =>
      `<text x="${groupCenters[index]}" y="198" text-anchor="middle" class="comparison-x-label">${metric.label}</text>`
    ).join('');
    const valuesDescription = metrics.map((metric) => hasComparison
      ? `${metric.label}: ${previousLabel} ${signedCurrency(previous[metric.key], formatMoney)}, ${currentLabel} ${signedCurrency(current[metric.key], formatMoney)}`
      : `${metric.label}: ${currentLabel} ${signedCurrency(current[metric.key], formatMoney)}`
    ).join('. ');
    const legend = hasComparison
      ? `<div class="comparison-legend" aria-hidden="true">
          <span><i class="comparison-legend-swatch previous"></i>${escapeHtml(previousLabel)}</span>
          <span><i class="comparison-legend-swatch current"></i>${escapeHtml(currentLabel)}</span>
        </div>`
      : '';
    const emptyMessage = !hasActivity
      ? `Chưa có thu hoặc chi trong ${hasComparison ? 'hai tháng' : 'kỳ này'}; biểu đồ hiển thị mốc 0.`
      : !hasComparison
        ? 'Chưa có dữ liệu tháng trước để so sánh; biểu đồ hiển thị kỳ hiện tại.'
        : '';

    return `<figure class="comparison-figure">
      <div class="comparison-chart-wrap">
        <svg class="comparison-chart" viewBox="0 0 360 216" role="img" aria-labelledby="comparisonChartTitle comparisonChartDescription" preserveAspectRatio="xMidYMid meet">
          <title id="comparisonChartTitle">Thu nhập, chi tiêu và dòng tiền ròng theo tháng</title>
          <desc id="comparisonChartDescription">${escapeHtml(valuesDescription)}. Trục đứng tính bằng đồng Việt Nam.</desc>
          ${grid}${bars}${xLabels}
        </svg>
      </div>
      ${legend}
      ${emptyMessage ? `<p class="comparison-empty" role="status">${emptyMessage}</p>` : ''}
    </figure>`;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;',
    }[character]));
  }

  return { render };
});
