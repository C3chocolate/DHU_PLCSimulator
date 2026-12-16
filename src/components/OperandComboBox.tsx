import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { PHYSICAL_INPUTS, PHYSICAL_OUTPUTS } from '../plc/address';
import { DbInstanceInfo } from '../plc/treeOps';
import { PlcSnapshot, PlcTag } from '../plc/types';

interface OptionItem {
  value: string;
  addr: string;
  desc: string;
  group: string;
}

interface OperandComboBoxProps {
  value: string;
  tags: PlcTag[];
  dbInstances: DbInstanceInfo[];
  snapshot: PlcSnapshot;
  placeholder?: string;
  onChange: (val: string) => void;
}

export const OperandComboBox: React.FC<OperandComboBoxProps> = ({
  value,
  tags,
  dbInstances,
  snapshot,
  placeholder,
  onChange,
}) => {
  const [open, setOpen] = useState(false);
  const [filterText, setFilterText] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const allOptions = useMemo<OptionItem[]>(() => {
    const items: OptionItem[] = [];
    const seen = new Set<string>();
    const seenDb = new Set<string>();

    // 1. User PLC tags
    for (const t of tags) {
      items.push({
        value: t.name,
        addr: t.address,
        desc: t.comment || t.dataType,
        group: '变量表',
      });
      seen.add(t.address.toUpperCase());
    }

    // 2. Auto-generated Timer & Counter DB instances from all ladder blocks (available immediately!)
    for (const inst of dbInstances) {
      seenDb.add(inst.dbName.toLowerCase());
      const dbAddr = `%DB${inst.dbNumber}`;
      if (inst.category === 'timer') {
        items.push({
          value: `${inst.dbName}.Q`,
          addr: dbAddr,
          desc: `${inst.type} 定时器输出位 (Bool)`,
          group: '定时器/计数器',
        });
        items.push({
          value: `${inst.dbName}.ET`,
          addr: dbAddr,
          desc: `${inst.type} 定时器当前时间 (Time)`,
          group: '定时器/计数器',
        });
      } else {
        items.push({
          value: `${inst.dbName}.Q`,
          addr: dbAddr,
          desc: `${inst.type} 计数器输出位 (Bool)`,
          group: '定时器/计数器',
        });
        items.push({
          value: `${inst.dbName}.CV`,
          addr: dbAddr,
          desc: `${inst.type} 计数器当前值 (Int)`,
          group: '定时器/计数器',
        });
      }
    }

    // Fallback: any extra runtime timers/counters not in current scan
    for (const tName of Object.keys(snapshot.timers)) {
      if (!seenDb.has(tName.toLowerCase())) {
        items.push({
          value: `${tName}.Q`,
          addr: '%DB',
          desc: `定时器 ${tName} 输出位`,
          group: '定时器/计数器',
        });
      }
    }
    for (const cName of Object.keys(snapshot.counters)) {
      if (!seenDb.has(cName.toLowerCase())) {
        items.push({
          value: `${cName}.Q`,
          addr: '%DB',
          desc: `计数器 ${cName} 输出位`,
          group: '定时器/计数器',
        });
        items.push({
          value: `${cName}.CV`,
          addr: '%DB',
          desc: `计数器 ${cName} 当前值`,
          group: '定时器/计数器',
        });
      }
    }

    // 3. Common Clock Memory bits
    const clocks = [
      { v: '%M0.3', d: '时钟脉冲 2Hz (0.5s)' },
      { v: '%M0.5', d: '时钟脉冲 1Hz (1s)' },
      { v: '%M0.7', d: '时钟脉冲 0.5Hz (2s)' },
    ];
    for (const c of clocks) {
      if (!seen.has(c.v)) {
        items.push({ value: c.v, addr: c.v, desc: c.d, group: '时钟存储器' });
      }
    }

    // 4. Physical Inputs K1-K16
    for (const inp of PHYSICAL_INPUTS) {
      items.push({
        value: inp.addr,
        addr: inp.addr,
        desc: `实验台开关 ${inp.label}`,
        group: '实物输入',
      });
    }

    // 5. Physical Outputs Q136.0-Q137.7
    for (const out of PHYSICAL_OUTPUTS) {
      items.push({
        value: out.addr,
        addr: out.addr,
        desc: `输出灯 ${out.label}`,
        group: '实物输出',
      });
    }

    return items;
  }, [tags, dbInstances, snapshot.timers, snapshot.counters]);

  const filtered = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return allOptions;
    return allOptions.filter(
      (o) =>
        o.value.toLowerCase().includes(q) ||
        o.addr.toLowerCase().includes(q) ||
        o.desc.toLowerCase().includes(q)
    );
  }, [allOptions, filterText]);

  return (
    <div className="combo-wrap" ref={wrapRef}>
      <div className="combo-input-row">
        <input
          value={value}
          placeholder={placeholder}
          onFocus={() => {
            setFilterText('');
            setOpen(true);
          }}
          onChange={(e) => {
            onChange(e.target.value);
            setFilterText(e.target.value);
            setOpen(true);
          }}
        />
        <button
          type="button"
          className="combo-toggle-btn"
          title="展开全部变量与地址"
          onClick={() => {
            setFilterText('');
            setOpen((o) => !o);
          }}
        >
          <ChevronDown size={14} />
        </button>
      </div>

      {open && (
        <div className="combo-popup">
          {filtered.length === 0 ? (
            <div className="combo-empty">无匹配变量，可直接手动输入地址如 %M100.0</div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={`${item.group}-${item.value}-${idx}`}
                type="button"
                className={`combo-option ${item.value === value ? 'combo-opt-active' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onChange(item.value);
                  setOpen(false);
                }}
              >
                <span className="combo-opt-val">{item.value}</span>
                <span className="combo-opt-addr">{item.addr}</span>
                <span className="combo-opt-desc">{item.desc}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
};
