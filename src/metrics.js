// In-memory service metrics, served in the Prometheus text format on GET /metrics.
// Counters only go up; the scraper turns them into rates (ingest rate, duplicate rate).

const LATENCY_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1];

export function createMetrics() {
  const requests = new Map(); // "route|status" -> count
  const events = new Map(); // "type|result" -> count
  const latency = new Map(); // route -> { buckets, sum, count }

  function inc(map, key) {
    map.set(key, (map.get(key) ?? 0) + 1);
  }

  function observeRequest({ route, status, seconds }) {
    inc(requests, `${route}|${status}`);
    let h = latency.get(route);
    if (!h) {
      h = { buckets: LATENCY_BUCKETS.map(() => 0), sum: 0, count: 0 };
      latency.set(route, h);
    }
    LATENCY_BUCKETS.forEach((le, i) => {
      if (seconds <= le) h.buckets[i] += 1;
    });
    h.sum += seconds;
    h.count += 1;
  }

  function observeEvent(type, created) {
    inc(events, `${type}|${created ? 'created' : 'duplicate'}`);
  }

  function render() {
    const lines = [
      '# HELP http_requests_total HTTP requests by route and status code.',
      '# TYPE http_requests_total counter',
    ];
    for (const [key, n] of requests) {
      const [route, status] = key.split('|');
      lines.push(`http_requests_total{route="${route}",status="${status}"} ${n}`);
    }

    lines.push('# HELP device_events_total Events received, by type and whether they were new or duplicates.');
    lines.push('# TYPE device_events_total counter');
    for (const [key, n] of events) {
      const [type, result] = key.split('|');
      lines.push(`device_events_total{type="${type}",result="${result}"} ${n}`);
    }

    lines.push('# HELP http_request_duration_seconds Request latency by route.');
    lines.push('# TYPE http_request_duration_seconds histogram');
    for (const [route, h] of latency) {
      LATENCY_BUCKETS.forEach((le, i) => {
        lines.push(`http_request_duration_seconds_bucket{route="${route}",le="${le}"} ${h.buckets[i]}`);
      });
      lines.push(`http_request_duration_seconds_bucket{route="${route}",le="+Inf"} ${h.count}`);
      lines.push(`http_request_duration_seconds_sum{route="${route}"} ${h.sum}`);
      lines.push(`http_request_duration_seconds_count{route="${route}"} ${h.count}`);
    }

    return lines.join('\n') + '\n';
  }

  return { observeRequest, observeEvent, render };
}
