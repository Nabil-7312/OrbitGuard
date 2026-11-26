import React, { useState } from "react";
import type { ConjunctionCandidate, ScreeningPolicy } from "../types/orbitguard";

interface SeparationChartProps {
  candidate: ConjunctionCandidate | null;
  policy: ScreeningPolicy | null;
}

export const SeparationChart: React.FC<SeparationChartProps> = ({
  candidate,
  policy,
}) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (!candidate || candidate.separation_series.length < 2) {
    return (
      <div className="h-[220px] w-full bg-[#0E131D] border border-slate-800 rounded-lg flex items-center justify-center text-sm text-slate-400">
        Select a conjunction candidate to inspect the SGP4 separation distance and relative velocity profile.
      </div>
    );
  }

  const series = candidate.separation_series;
  const width = 820;
  const height = 210;
  const padL = 56;
  const padR = 54;
  const padT = 22;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxDist = Math.max(...series.map((d) => d.distance_km), 50);
  const minDist = 0;
  const maxVel = Math.max(...series.map((d) => d.relative_velocity_km_s), 16);
  const minHours = series[0].offset_hours;
  const maxHours = Math.max(series[series.length - 1].offset_hours, 1);

  const xFor = (h: number) => padL + ((h - minHours) / (maxHours - minHours)) * plotW;
  const yDistFor = (km: number) =>
    padT + plotH - ((km - minDist) / (maxDist - minDist)) * plotH;
  const yVelFor = (v: number) => padT + plotH - (v / maxVel) * plotH;

  const distPath = series
    .map((pt, i) => `${i === 0 ? "M" : "L"}${xFor(pt.offset_hours).toFixed(1)},${yDistFor(pt.distance_km).toFixed(1)}`)
    .join(" ");

  const velPath = series
    .map((pt, i) => `${i === 0 ? "M" : "L"}${xFor(pt.offset_hours).toFixed(1)},${yVelFor(pt.relative_velocity_km_s).toFixed(1)}`)
    .join(" ");

  const activePoint = hoverIdx !== null ? series[hoverIdx] : null;

  return (
    <div className="bg-[#0E131D] border border-slate-800 rounded-lg p-4">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">
            SGP4 Separation & Relative Velocity Profile
          </h3>
          <p className="text-xs text-slate-400 font-mono tabular-nums">
            {candidate.primary_name} vs {candidate.secondary_name} · TCA{" "}
            {candidate.tca_utc} · Refined Miss {candidate.miss_distance_km.toFixed(3)} km
          </p>
        </div>
        <div className="flex items-center gap-4 text-xs font-mono tabular-nums">
          <span className="text-cyan-400">── Separation (km)</span>
          <span className="text-amber-400">┄┄ Rel. Velocity (km/s)</span>
        </div>
      </div>

      <div className="relative w-full">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-[190px] overflow-visible cursor-crosshair"
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const relX = ((e.clientX - rect.left) / rect.width) * width;
            const ratio = Math.max(0, Math.min(1, (relX - padL) / plotW));
            const idx = Math.round(ratio * (series.length - 1));
            setHoverIdx(idx);
          }}
          onMouseLeave={() => setHoverIdx(null)}
        >
          {/* Horizontal gridlines */}
          {[0, 0.25, 0.5, 0.75, 1].map((t) => {
            const y = padT + plotH * (1 - t);
            const val = maxDist * t;
            const velVal = maxVel * t;
            return (
              <g key={t}>
                <line
                  x1={padL}
                  x2={width - padR}
                  y1={y}
                  y2={y}
                  stroke="#1E293B"
                  strokeWidth="1"
                />
                <text
                  x={padL - 8}
                  y={y + 4}
                  textAnchor="end"
                  className="fill-slate-400 text-[10px] font-mono"
                >
                  {val.toFixed(0)}
                </text>
                <text
                  x={width - padR + 8}
                  y={y + 4}
                  textAnchor="start"
                  className="fill-amber-400/80 text-[10px] font-mono"
                >
                  {velVal.toFixed(1)}
                </text>
              </g>
            );
          })}

          {/* Policy threshold line if enabled & within range */}
          {policy?.enabled && policy.medium_miss_km <= maxDist && (
            <g>
              <line
                x1={padL}
                x2={width - padR}
                y1={yDistFor(policy.medium_miss_km)}
                y2={yDistFor(policy.medium_miss_km)}
                stroke="#F43F5E"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              <text
                x={padL + 6}
                y={yDistFor(policy.medium_miss_km) - 4}
                className="fill-rose-400 text-[10px] font-mono"
              >
                MEDIUM THRESHOLD ({policy.medium_miss_km} km)
              </text>
            </g>
          )}

          {/* Relative velocity dashed curve */}
          <path
            d={velPath}
            fill="none"
            stroke="#F59E0B"
            strokeWidth="1.5"
            strokeDasharray="4 3"
            opacity="0.8"
          />

          {/* Separation distance solid curve */}
          <path d={distPath} fill="none" stroke="#06B6D4" strokeWidth="2" />

          {/* X-axis ticks */}
          {[0, 0.25, 0.5, 0.75, 1].map((t) => {
            const h = minHours + (maxHours - minHours) * t;
            const x = xFor(h);
            return (
              <text
                key={t}
                x={x}
                y={height - 8}
                textAnchor="middle"
                className="fill-slate-400 text-[10px] font-mono"
              >
                +{h.toFixed(1)}h
              </text>
            );
          })}

          {/* Axis labels */}
          <text x={padL} y={12} className="fill-slate-400 text-[10px] font-mono">
            KM
          </text>
          <text
            x={width - padR}
            y={12}
            textAnchor="end"
            className="fill-amber-400/80 text-[10px] font-mono"
          >
            KM/S
          </text>

          {/* Interactive crosshair */}
          {activePoint && (
            <g>
              <line
                x1={xFor(activePoint.offset_hours)}
                x2={xFor(activePoint.offset_hours)}
                y1={padT}
                y2={padT + plotH}
                stroke="#94A3B8"
                strokeWidth="1"
                strokeDasharray="2 2"
              />
              <circle
                cx={xFor(activePoint.offset_hours)}
                cy={yDistFor(activePoint.distance_km)}
                r="4"
                fill="#06B6D4"
                stroke="#07090E"
                strokeWidth="1.5"
              />
              <circle
                cx={xFor(activePoint.offset_hours)}
                cy={yVelFor(activePoint.relative_velocity_km_s)}
                r="3.5"
                fill="#F59E0B"
                stroke="#07090E"
                strokeWidth="1.5"
              />
            </g>
          )}
        </svg>

        {activePoint && (
          <div className="mt-1 flex items-center justify-between text-xs font-mono tabular-nums bg-slate-900/90 border border-slate-800 rounded px-3 py-1.5 text-slate-200">
            <span>T+{activePoint.offset_hours.toFixed(2)}h ({activePoint.timestamp_utc})</span>
            <span className="text-cyan-400">
              Separation: {activePoint.distance_km.toFixed(2)} km
            </span>
            <span className="text-amber-400">
              Rel. Vel: {activePoint.relative_velocity_km_s.toFixed(3)} km/s
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
