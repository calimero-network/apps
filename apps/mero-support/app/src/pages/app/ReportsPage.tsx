/** Reports: the desk's numbers over the last 14 days, satisfaction and load per agent. */
import React from 'react';
import styled from 'styled-components';

import { tokens as t } from '../../theme';
import { useDesk, useDeskView } from '../../desk/DeskProvider';
import { duration } from '../../desk/format';
import type { Stats } from '../../desk/types';
import AvatarGlyph from '../../components/AvatarGlyph';
import { Page, Panel } from '../../components/ui';
import { Intro } from './KnowledgePage';

function Chart({ days }: { days: [string, number][] }): React.ReactElement {
  const max = Math.max(1, ...days.map(([, n]) => n));
  const W = 640;
  const H = 150;
  const bw = W / Math.max(1, days.length);
  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H + 22}`} width="100%" role="img" aria-label="New conversations per day">
      {[0.25, 0.5, 0.75, 1].map((f) => (
        <line key={f} x1={0} x2={W} y1={H - f * H} y2={H - f * H} className="grid" />
      ))}
      {days.map(([d, n], i) => (
        <g key={d}>
          <rect x={i * bw + bw * 0.18} y={H - (n / max) * H} width={bw * 0.64} height={(n / max) * H || 1.5} rx={3}>
            <title>{`${d}: ${n}`}</title>
          </rect>
          {n > 0 && (
            <text x={i * bw + bw / 2} y={Math.max(11, H - (n / max) * H - 5)} textAnchor="middle" className="val">
              {n}
            </text>
          )}
          {i % 2 === 0 && (
            <text x={i * bw + bw / 2} y={H + 16} textAnchor="middle" className="day">
              {d.slice(5)}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}

export default function ReportsPage(): React.ReactElement {
  const { nameOf, hasName } = useDesk();
  const { data: s, error } = useDeskView<Stats>('stats', { days: 14 });
  if (error) {
    return (
      <Page>
        <Panel>
          <p>{error}</p>
        </Panel>
      </Page>
    );
  }
  if (!s) return <Page />;
  const csat = s.rated ? Math.round((100 * s.ratedGood) / s.rated) : null;
  const days = Object.entries(s.createdPerDay);
  const total = days.reduce((n, [, v]) => n + v, 0);
  const agents = Object.entries(s.byAgent).sort((a, b) => b[1] - a[1]);
  const maxAgent = Math.max(1, ...agents.map(([, n]) => n));
  const cards: [string, React.ReactNode, string?][] = [
    ['Open', s.counts.open ?? 0, 'waiting for an agent'],
    ['Pending', s.counts.pending ?? 0, 'waiting for the customer'],
    ['Solved', s.counts.solved ?? 0],
    ['Median first reply', duration(s.medianFirstResponseMinutes)],
    ['Median resolution', duration(s.medianResolutionMinutes)],
    ['SLA breaches', s.slaBreaches, 'first replies past their target'],
  ];
  return (
    <Page>
      <Intro>
        <div>
          <h1>Reports</h1>
          <p>Counts, response times and satisfaction, computed by the desk itself over its own data.</p>
        </div>
      </Intro>
      <Cards>
        {cards.map(([k, v, hint]) => (
          <div className="card" key={k}>
            <div className="k">{k}</div>
            <div className="v">{v}</div>
            {hint && <div className="h">{hint}</div>}
          </div>
        ))}
      </Cards>
      <Two>
        <Panel>
          <h3>
            New conversations <span className="muted">last 14 days · {total}</span>
          </h3>
          <ChartWrap>
            <Chart days={days} />
          </ChartWrap>
        </Panel>
        <Panel>
          <h3>Satisfaction</h3>
          <Csat>
            <div className="ring" style={{ ['--p' as string]: `${csat ?? 0}` }}>
              <span>{csat == null ? '—' : `${csat}%`}</span>
            </div>
            <div className="legend">
              <div>
                <b>{s.ratedGood}</b> good
              </div>
              <div>
                <b>{s.rated - s.ratedGood}</b> bad
              </div>
              <div className="muted">{s.rated} rated after solving</div>
            </div>
          </Csat>
        </Panel>
      </Two>
      <Panel>
        <h3>Assigned per agent</h3>
        {agents.length === 0 ? (
          <p className="muted">No assignments yet.</p>
        ) : (
          <Agents>
            {agents.map(([a, n]) => (
              <div className="row" key={a}>
                <AvatarGlyph seed={hasName(a) ? nameOf(a) : a} size="sm" keyFallback={!hasName(a)} />
                <span className="name" title={a}>
                  {nameOf(a)}
                </span>
                <span className="bar">
                  <span style={{ width: `${(100 * n) / maxAgent}%` }} />
                </span>
                <b>{n}</b>
              </div>
            ))}
          </Agents>
        )}
      </Panel>
    </Page>
  );
}

const Cards = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: 12px;
  .card {
    background: ${t.color.panel};
    border: 1px solid ${t.color.edge};
    border-radius: ${t.radiusLg};
    padding: 16px 18px;
    box-shadow: ${t.shadow};
  }
  .k { font-size: 12px; font-weight: 600; color: ${t.color.text2}; }
  .v { font-size: 26px; font-weight: 700; letter-spacing: -0.03em; margin-top: 4px; font-variant-numeric: tabular-nums; }
  .h { font-size: 11.5px; color: ${t.color.text3}; margin-top: 2px; }
`;
const Two = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(240px, 1fr);
  gap: 16px;
  @media (max-width: 1000px) { grid-template-columns: minmax(0, 1fr); }
  .muted { color: ${t.color.text3}; font-weight: 500; font-size: 12px; }
`;
const ChartWrap = styled.div`
  .chart rect { fill: ${t.color.accent}; }
  .chart rect:hover { fill: ${t.color.accentHover}; }
  .chart .grid { stroke: ${t.color.border}; stroke-width: 1; }
  .chart text { fill: ${t.color.text3}; font-size: 10px; font-family: ${t.font.sans}; }
  .chart .val { fill: ${t.color.text2}; font-weight: 600; }
`;
const Csat = styled.div`
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 8px 0;
  .ring {
    --p: 0;
    width: 112px;
    height: 112px;
    border-radius: 50%;
    background: conic-gradient(${t.color.done} calc(var(--p) * 1%), ${t.color.raised2} 0);
    display: grid;
    place-items: center;
    flex: 0 0 auto;
  }
  .ring span {
    width: 84px;
    height: 84px;
    border-radius: 50%;
    background: ${t.color.panel};
    display: grid;
    place-items: center;
    font-size: 22px;
    font-weight: 700;
    letter-spacing: -0.03em;
  }
  .legend { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: ${t.color.text2}; }
  .legend b { color: ${t.color.text}; }
  .muted { color: ${t.color.text3}; font-size: 12px; }
`;
const Agents = styled.div`
  display: flex;
  flex-direction: column;
  gap: 10px;
  .row { display: flex; align-items: center; gap: 10px; font-size: 13px; }
  .name { width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar { flex: 1 1 auto; height: 8px; border-radius: 999px; background: ${t.color.raised2}; overflow: hidden; }
  .bar span { display: block; height: 100%; background: ${t.color.accent}; border-radius: 999px; }
  b { width: 32px; text-align: right; font-variant-numeric: tabular-nums; }
`;
