import React from 'react';
import { CLOCK_MEMORY_BITS, formatTimeMs } from '../plc/address';
import { PlcProject, PlcSnapshot } from '../plc/types';

interface WatchTableProps {
  project: PlcProject;
  snapshot: PlcSnapshot;
  onChangeClock: (enabled: boolean, byte: number) => void;
  onForceBit: (key: string, val: boolean) => void;
}

export const WatchTable: React.FC<WatchTableProps> = ({
  project,
  snapshot,
  onChangeClock,
  onForceBit,
}) => {
  const activeMBits = Object.entries(snapshot.memoryBits)
    .filter(([k]) => {
      if (!project.clockMemoryEnabled) return true;
      return !k.startsWith(`M${project.clockMemoryByte}.`);
    })
    .sort(([a], [b]) => a.localeCompare(b));

  const timers = Object.values(snapshot.timers);
  const counters = Object.values(snapshot.counters);
  const words = Object.entries(snapshot.memoryWords);

  return (
    <div className="watch-wrap">
      <div className="watch-section">
        <div className="watch-section-header">
          <strong>时钟存储器 (Clock Memory — CPU 属性)</strong>
          <label className="clock-toggle">
            <input
              type="checkbox"
              checked={project.clockMemoryEnabled}
              onChange={(e) => onChangeClock(e.target.checked, project.clockMemoryByte)}
            />
            启用时钟存储器字节 MB
            <input
              type="number"
              min={0}
              max={255}
              style={{ width: 52, marginLeft: 4 }}
              value={project.clockMemoryByte}
              onChange={(e) =>
                onChangeClock(
                  project.clockMemoryEnabled,
                  Math.max(0, Math.min(255, parseInt(e.target.value || '0', 10)))
                )
              }
            />
          </label>
        </div>
        <div className="clock-grid">
          {CLOCK_MEMORY_BITS.map((clk) => {
            const bitKey = `M${project.clockMemoryByte}.${clk.bit}`;
            const active = !!snapshot.memoryBits[bitKey];
            return (
              <div key={clk.bit} className={`clock-chip ${active ? 'clk-on' : ''}`}>
                <span className={`mini-led ${active ? 'led-green' : ''}`} />
                <span className="clk-addr">%{bitKey}</span>
                <span className="clk-freq">{clk.freqHz}</span>
                <span className="clk-desc">{clk.desc}</span>
              </div>
            );
          })}
        </div>
      </div>

      <div className="watch-grid-2">
        <div className="watch-section">
          <div className="watch-section-header">
            <strong>定时器实时状态 (IEC Timers)</strong>
          </div>
          {timers.length === 0 ? (
            <div className="watch-empty">运行程序后自动显示已使用的 TON/TOF/TP</div>
          ) : (
            <table className="tia-table">
              <thead>
                <tr>
                  <th>实例</th>
                  <th>类型</th>
                  <th>PT</th>
                  <th>ET (当前)</th>
                  <th>Q</th>
                </tr>
              </thead>
              <tbody>
                {timers.map((t) => (
                  <tr key={t.dbName}>
                    <td>{t.dbName}</td>
                    <td>{t.type}</td>
                    <td>{formatTimeMs(t.ptMs)}</td>
                    <td className="mono">{formatTimeMs(t.etMs)}</td>
                    <td className={t.q ? 'val-true' : 'val-false'}>
                      {t.q ? 'TRUE' : 'FALSE'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="watch-section">
          <div className="watch-section-header">
            <strong>计数器实时状态 (IEC Counters)</strong>
          </div>
          {counters.length === 0 ? (
            <div className="watch-empty">运行程序后自动显示已使用的 CTU/CTD</div>
          ) : (
            <table className="tia-table">
              <thead>
                <tr>
                  <th>实例</th>
                  <th>类型</th>
                  <th>PV</th>
                  <th>CV (当前)</th>
                  <th>Q</th>
                </tr>
              </thead>
              <tbody>
                {counters.map((c) => (
                  <tr key={c.dbName}>
                    <td>{c.dbName}</td>
                    <td>{c.type}</td>
                    <td>{c.pv}</td>
                    <td className="mono">{c.cv}</td>
                    <td className={c.q ? 'val-true' : 'val-false'}>
                      {c.q ? 'TRUE' : 'FALSE'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <div className="watch-section">
        <div className="watch-section-header">
          <strong>内部位存储器 (%M) & 字存储器 (%MW)</strong>
        </div>
        {activeMBits.length === 0 && words.length === 0 ? (
          <div className="watch-empty">暂无激活的 %M / %MW 存储区</div>
        ) : (
          <div className="mem-chip-list">
            {activeMBits.map(([k, v]) => (
              <button
                key={k}
                type="button"
                className={`mem-chip ${v ? 'mem-on' : ''}`}
                title="点击可强制翻转该位"
                onClick={() => onForceBit(k, !v)}
              >
                <span className={`mini-led ${v ? 'led-green' : ''}`} />%{k} = {v ? '1' : '0'}
              </button>
            ))}
            {words.map(([k, v]) => (
              <div key={k} className="mem-chip">
                %{k} = <strong>{v}</strong>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
