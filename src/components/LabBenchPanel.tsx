import React, { useState } from 'react';
import {
  PHYSICAL_INPUTS,
  PHYSICAL_OUTPUTS,
  normalizeAddress,
} from '../plc/address';
import { PlcSnapshot, PlcTag } from '../plc/types';

interface LabBenchPanelProps {
  tags: PlcTag[];
  snapshot: PlcSnapshot;
  physicalInputs: Record<string, boolean>;
  onSetInput: (key: string, value: boolean) => void;
  onCpuStart: () => void;
  onCpuStop: () => void;
  onCpuMres: () => void;
}

export const LabBenchPanel: React.FC<LabBenchPanelProps> = ({
  tags,
  snapshot,
  physicalInputs,
  onSetInput,
  onCpuStart,
  onCpuStop,
  onCpuMres,
}) => {
  // Per-switch momentary (点动) mode map; default false = toggle switch (自锁钮子开关)
  const [momentaryMap, setMomentaryMap] = useState<Record<string, boolean>>({});

  const tagNameForAddr = (addr: string): string => {
    const norm = normalizeAddress(addr).toUpperCase();
    const found = tags.find(
      (t) => normalizeAddress(t.address).toUpperCase() === norm
    );
    return found ? found.name : '';
  };

  const toggleMomentary = (key: string) => {
    setMomentaryMap((prev) => {
      const next = !prev[key];
      if (next && physicalInputs[key]) {
        onSetInput(key, false);
      }
      return { ...prev, [key]: next };
    });
  };

  const isRun = snapshot.cpuMode === 'RUN';

  return (
    <div className="lab-bench-panel">
      {/* Top: SIMATIC S7-300 CPU 314C-2 PN/DP + Integrated DI16/DO16 */}
      <div className="s7-rack">
        <div className="s7-cpu-module">
          <div className="s7-brand-row">
            <span className="s7-model">CPU314C-2 PN/DP</span>
            <span className="s7-siemens">SIEMENS</span>
          </div>
          <div className="s7-cpu-body">
            <div className="s7-led-col">
              <div className="s7-led-item">
                <span className="s7-led led-red-off" />
                <span>SF</span>
              </div>
              <div className="s7-led-item">
                <span className="s7-led led-green-on" />
                <span>DC5V</span>
              </div>
              <div className="s7-led-item">
                <span className={`s7-led ${isRun ? 'led-green-on' : 'led-off'}`} />
                <span>RUN</span>
              </div>
              <div className="s7-led-item">
                <span className={`s7-led ${!isRun ? 'led-yellow-on' : 'led-off'}`} />
                <span>STOP</span>
              </div>
            </div>

            <div className="s7-mode-col">
              <div className="s7-series">SIMATIC S7-300</div>
              <div className="s7-mode-btns">
                <button
                  type="button"
                  className={`s7-mode-btn ${isRun ? 'active-run' : ''}`}
                  onClick={onCpuStart}
                >
                  RUN
                </button>
                <button
                  type="button"
                  className={`s7-mode-btn ${!isRun ? 'active-stop' : ''}`}
                  onClick={onCpuStop}
                >
                  STOP
                </button>
                <button
                  type="button"
                  className="s7-mode-btn mres-btn"
                  title="存储器复位 (清除所有 M/T/C/Q)"
                  onClick={onCpuMres}
                >
                  MRES
                </button>
              </div>
              <div className="s7-order-no">314-6EH04-0AB0</div>
            </div>
          </div>
        </div>

        {/* Integrated DO16 Output LEDs (%Q136.0 - %Q137.7) */}
        <div className="s7-io-module">
          <div className="s7-io-title">
            <span>DO16xDC24V 输出指示灯</span>
            <span className="s7-io-sub">%Q136.0 ~ %Q137.7</span>
          </div>
          <div className="s7-do-grid">
            {PHYSICAL_OUTPUTS.map((out) => {
              const on = !!snapshot.outputs[out.key];
              const sym = tagNameForAddr(out.addr);
              return (
                <div
                  key={out.key}
                  className={`do-led-card ${on ? 'do-on' : ''}`}
                  title={`${out.addr} ${sym ? `("${sym}")` : ''}`}
                >
                  <div className={`do-lamp ${on ? 'lamp-lit' : ''}`} />
                  <div className="do-info">
                    <span className="do-addr">Q{out.byte}.{out.bit}</span>
                    <span className="do-sym">{sym || out.label}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Bottom: 东华大学自动化系PLC实验台 (16 Digital Toggle Switches K1-K16) */}
      <div className="dhu-panel">
        <div className="dhu-panel-title">
          <span>东华大学自动化系PLC实验台</span>
          <span className="dhu-panel-sub">数字量输入 K1~K16 (%I136.0 ~ %I137.7)</span>
        </div>

        <div className="dhu-switch-grid">
          {PHYSICAL_INPUTS.map((inp) => {
            const on = !!physicalInputs[inp.key];
            const isMomentary = !!momentaryMap[inp.key];
            const sym = tagNameForAddr(inp.addr);
            return (
              <div key={inp.key} className={`switch-cell ${on ? 'sw-active' : ''}`}>
                <button
                  type="button"
                  className={`toggle-lever ${on ? 'lever-on' : ''}`}
                  title={`${inp.label} (${inp.addr}) ${sym ? `"${sym}"` : ''} — ${
                    isMomentary ? '按住接通，松开断开' : '点击切换开关状态'
                  }`}
                  onClick={() => {
                    if (!isMomentary) onSetInput(inp.key, !on);
                  }}
                  onMouseDown={() => {
                    if (isMomentary) onSetInput(inp.key, true);
                  }}
                  onMouseUp={() => {
                    if (isMomentary) onSetInput(inp.key, false);
                  }}
                  onMouseLeave={() => {
                    if (isMomentary && on) onSetInput(inp.key, false);
                  }}
                >
                  <span className="lever-ring">
                    <span className="lever-knob" />
                  </span>
                </button>
                <div className="sw-label">{inp.label}</div>
                <div className="sw-addr">I{inp.byte}.{inp.bit}</div>
                <div className="sw-sym" title={sym || '未命名'}>
                  {sym || '—'}
                </div>
                <button
                  type="button"
                  className={`sw-mode-pill ${isMomentary ? 'pill-mom' : ''}`}
                  title="切换该开关为 自锁(钮子开关) 或 点动(按钮)"
                  onClick={() => toggleMomentary(inp.key)}
                >
                  {isMomentary ? '点动' : '自锁'}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
