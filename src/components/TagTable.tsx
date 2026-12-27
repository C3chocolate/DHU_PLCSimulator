import React, { useMemo, useRef } from 'react';
import { Download, FileSpreadsheet, Image as ImageIcon, Plus, Trash2, Upload } from 'lucide-react';
import { formatTimeMs, normalizeAddress } from '../plc/address';
import {
  exportTagsToCsv,
  exportTagsToTiaXlsx,
  importTagsFromSpreadsheet,
} from '../plc/tiaExport';
import { collectDbInstances, genId } from '../plc/treeOps';
import { DataType, PlcSnapshot, PlcTag, ProgramBlock } from '../plc/types';

interface TagTableProps {
  projectName: string;
  tags: PlcTag[];
  blocks: ProgramBlock[];
  snapshot: PlcSnapshot;
  monitoring: boolean;
  onChangeTags: (tags: PlcTag[]) => void;
  onExportTiaTagHtml?: () => void;
}

export const TagTable: React.FC<TagTableProps> = ({
  projectName,
  tags,
  blocks,
  snapshot,
  monitoring,
  onChangeTags,
  onExportTiaTagHtml,
}) => {
  const dbInstances = useMemo(() => collectDbInstances(blocks), [blocks]);
  const importInputRef = useRef<HTMLInputElement>(null);

  const handleImportSpreadsheet = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = await importTagsFromSpreadsheet(file);
      if (parsed.length === 0) {
        alert('未在表格中找到有效变量（需包含 Name/名称 和 Logical Address/地址 列）。');
      } else {
        onChangeTags(parsed);
      }
    } catch {
      alert('读取 Excel/CSV 文件失败，请确认文件格式正确。');
    }
    e.target.value = '';
  };

  // Detect duplicate normalized addresses for live warning
  const duplicateAddrSet = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of tags) {
      const norm = normalizeAddress(t.address).toUpperCase();
      if (!norm) continue;
      counts.set(norm, (counts.get(norm) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [k, c] of counts.entries()) {
      if (c > 1) dups.add(k);
    }
    return dups;
  }, [tags]);

  const getNextAvailableAddress = (): string => {
    const used = new Set(
      tags.map((t) => normalizeAddress(t.address).toUpperCase())
    );

    const findNextBit = (
      area: 'I' | 'Q' | 'M',
      startByte: number,
      startBit: number,
      maxByte: number
    ): string | null => {
      let b = startByte;
      let bit = startBit;
      while (b <= maxByte) {
        const candidate = `%${area}${b}.${bit}`;
        if (!used.has(candidate)) return candidate;
        bit += 1;
        if (bit > 7) {
          bit = 0;
          b += 1;
        }
      }
      return null;
    };

    const lastTag = tags[tags.length - 1];
    if (lastTag) {
      const lastNorm = normalizeAddress(lastTag.address).toUpperCase();
      const mBit = lastNorm.match(/^%([IQM])(\d+)\.([0-7])$/);
      if (mBit) {
        const area = mBit[1] as 'I' | 'Q' | 'M';
        const byte = parseInt(mBit[2], 10);
        const bit = parseInt(mBit[3], 10);
        const maxByte = area === 'M' ? 255 : 137;
        const found = findNextBit(area, byte, bit + 1 > 7 ? 0 : bit + 1, maxByte);
        // Handle bit wrap when starting at bit 7
        const foundWrapped =
          bit === 7
            ? findNextBit(area, byte + 1, 0, maxByte)
            : found;
        if (foundWrapped) return foundWrapped;
      }
      const mWord = lastNorm.match(/^%MW(\d+)$/);
      if (mWord) {
        let w = parseInt(mWord[1], 10) + 2;
        while (w <= 254) {
          const cand = `%MW${w}`;
          if (!used.has(cand)) return cand;
          w += 2;
        }
      }
    }

    // Fallback: first unused %M100.0 .. %M255.7
    return findNextBit('M', 100, 0, 255) || '%M200.0';
  };

  const getNextUniqueName = (): string => {
    const usedNames = new Set(tags.map((t) => t.name.trim().toLowerCase()));
    let n = tags.length + 1;
    while (usedNames.has(`变量_${n}`)) n += 1;
    return `变量_${n}`;
  };

  const addTag = () => {
    const nextAddr = getNextAvailableAddress();
    const nextType: DataType = nextAddr.startsWith('%MW') ? 'Int' : 'Bool';
    onChangeTags([
      ...tags,
      {
        id: genId('tag'),
        name: getNextUniqueName(),
        dataType: nextType,
        address: nextAddr,
        comment: '',
      },
    ]);
  };

  const updateTag = (id: string, patch: Partial<PlcTag>) => {
    onChangeTags(tags.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  };

  const deleteTag = (id: string) => {
    onChangeTags(tags.filter((t) => t.id !== id));
  };

  const getLiveVal = (addr: string): string => {
    const norm = normalizeAddress(addr).replace(/^%/, '').toUpperCase();
    if (norm.startsWith('I')) return snapshot.inputs[norm] ? 'TRUE' : 'FALSE';
    if (norm.startsWith('Q')) return snapshot.outputs[norm] ? 'TRUE' : 'FALSE';
    if (norm.startsWith('MW')) return String(snapshot.memoryWords[norm] ?? 0);
    if (norm.startsWith('M')) return snapshot.memoryBits[norm] ? 'TRUE' : 'FALSE';
    return '-';
  };

  return (
    <div className="tag-table-wrap">
      <div className="tag-table-toolbar">
        <div>
          <strong>默认变量表 (Default tag table)</strong>
          <span className="tag-hint">
            支持实物地址：%I136.0~%I137.7 (K1~K16)、%Q136.0~%Q137.7 (DO0~15)、%M、%MW
          </span>
        </div>
        <div className="tag-toolbar-actions">
          {onExportTiaTagHtml && (
            <button
              type="button"
              className="tia-btn-outline"
              title="导出 1:1 还原 TIA Portal V14 外观的默认变量表 HTML（支持一键存 3x 高清 PNG）"
              onClick={onExportTiaTagHtml}
            >
              <ImageIcon size={14} /> 导出 TIA 变量表
            </button>
          )}
          <button
            type="button"
            className="tia-btn-outline"
            title="导出为 TIA Portal V14 默认变量表兼容 Excel (.xlsx)"
            onClick={() => exportTagsToTiaXlsx(tags, projectName)}
          >
            <FileSpreadsheet size={14} /> 导出 TIA Excel
          </button>
          <button
            type="button"
            className="tia-btn-outline"
            title="导出为 CSV 表格"
            onClick={() => exportTagsToCsv(tags, projectName)}
          >
            <Download size={14} /> 导出 CSV
          </button>
          <button
            type="button"
            className="tia-btn-outline"
            title="导入 TIA Portal V14 导出的 .xlsx 或 .csv 变量表"
            onClick={() => importInputRef.current?.click()}
          >
            <Upload size={14} /> 导入 Excel/CSV
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            style={{ display: 'none' }}
            onChange={handleImportSpreadsheet}
          />
          <button type="button" className="tia-btn-sm" onClick={addTag}>
            <Plus size={14} /> 添加变量
          </button>
        </div>
      </div>

      <div className="tag-table-scroll">
        <table className="tia-table">
          <thead>
            <tr>
              <th style={{ width: 42 }}>#</th>
              <th style={{ width: 170 }}>名称 (Name)</th>
              <th style={{ width: 95 }}>数据类型</th>
              <th style={{ width: 130 }}>地址 (Address)</th>
              {monitoring && <th style={{ width: 90 }}>监视值</th>}
              <th>注释 (Comment)</th>
              <th style={{ width: 46 }}>操作</th>
            </tr>
          </thead>
          <tbody>
            {tags.map((tag, i) => {
              const live = monitoring ? getLiveVal(tag.address) : '';
              const normAddr = normalizeAddress(tag.address).toUpperCase();
              const isDupAddr = duplicateAddrSet.has(normAddr);
              return (
                <tr key={tag.id} className={isDupAddr ? 'tag-row-dup' : ''}>
                  <td className="row-num">{i + 1}</td>
                  <td>
                    <input
                      value={tag.name}
                      onChange={(e) => updateTag(tag.id, { name: e.target.value })}
                    />
                  </td>
                  <td>
                    <select
                      value={tag.dataType}
                      onChange={(e) =>
                        updateTag(tag.id, { dataType: e.target.value as DataType })
                      }
                    >
                      <option value="Bool">Bool</option>
                      <option value="Int">Int</option>
                      <option value="Time">Time</option>
                    </select>
                  </td>
                  <td>
                    <input
                      className={`addr-input ${isDupAddr ? 'addr-dup' : ''}`}
                      title={isDupAddr ? `地址 ${normAddr} 与其他变量重复！` : ''}
                      value={tag.address}
                      onChange={(e) => updateTag(tag.id, { address: e.target.value })}
                      onBlur={(e) =>
                        updateTag(tag.id, { address: normalizeAddress(e.target.value) })
                      }
                    />
                  </td>
                  {monitoring && (
                    <td
                      className={`live-cell ${
                        live === 'TRUE' ? 'val-true' : live === 'FALSE' ? 'val-false' : ''
                      }`}
                    >
                      {live}
                    </td>
                  )}
                  <td>
                    <input
                      value={tag.comment}
                      placeholder="备注..."
                      onChange={(e) => updateTag(tag.id, { comment: e.target.value })}
                    />
                  </td>
                  <td>
                    <button
                      type="button"
                      className="icon-del-btn"
                      title="删除变量"
                      onClick={() => deleteTag(tag.id)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {dbInstances.length > 0 && (
          <div className="auto-db-section">
            <div className="auto-db-header">
              <strong>自动生成的背景数据块 (定时器 / 计数器 Instance DBs)</strong>
              <span className="tag-hint">
                放置定时器或计数器后自动生成，可直接在梯形图下拉框中引用其 .Q / .ET / .CV
              </span>
            </div>
            <table className="tia-table">
              <thead>
                <tr>
                  <th style={{ width: 90 }}>背景块</th>
                  <th style={{ width: 150 }}>可用引用名</th>
                  <th style={{ width: 95 }}>数据类型</th>
                  <th style={{ width: 130 }}>指令 / 所在块</th>
                  {monitoring && <th style={{ width: 110 }}>实时值</th>}
                  <th>说明</th>
                </tr>
              </thead>
              <tbody>
                {dbInstances.flatMap((inst) => {
                  const dbAddr = `%DB${inst.dbNumber}`;
                  if (inst.category === 'timer') {
                    const rt = snapshot.timers[inst.dbName];
                    return [
                      <tr key={`${inst.dbName}-q`} className="auto-db-row">
                        <td className="addr-input">{dbAddr}</td>
                        <td className="mono"><strong>{inst.dbName}.Q</strong></td>
                        <td>Bool</td>
                        <td>{inst.type} ({inst.blockName})</td>
                        {monitoring && (
                          <td className={rt?.q ? 'val-true' : 'val-false'}>
                            {rt?.q ? 'TRUE' : 'FALSE'}
                          </td>
                        )}
                        <td className="auto-db-desc">定时器输出位（到时为 TRUE）</td>
                      </tr>,
                      <tr key={`${inst.dbName}-et`} className="auto-db-row">
                        <td className="addr-input">{dbAddr}</td>
                        <td className="mono">{inst.dbName}.ET</td>
                        <td>Time</td>
                        <td>{inst.type} ({inst.blockName})</td>
                        {monitoring && (
                          <td className="mono">{rt ? formatTimeMs(rt.etMs) : 'T#0ms'}</td>
                        )}
                        <td className="auto-db-desc">定时器当前已计时时间</td>
                      </tr>,
                    ];
                  }
                  const rt = snapshot.counters[inst.dbName];
                  return [
                    <tr key={`${inst.dbName}-q`} className="auto-db-row">
                      <td className="addr-input">{dbAddr}</td>
                      <td className="mono"><strong>{inst.dbName}.Q</strong></td>
                      <td>Bool</td>
                      <td>{inst.type} ({inst.blockName})</td>
                      {monitoring && (
                        <td className={rt?.q ? 'val-true' : 'val-false'}>
                          {rt?.q ? 'TRUE' : 'FALSE'}
                        </td>
                      )}
                      <td className="auto-db-desc">计数器输出位（达到 PV 为 TRUE）</td>
                    </tr>,
                    <tr key={`${inst.dbName}-cv`} className="auto-db-row">
                      <td className="addr-input">{dbAddr}</td>
                      <td className="mono">{inst.dbName}.CV</td>
                      <td>Int</td>
                      <td>{inst.type} ({inst.blockName})</td>
                      {monitoring && <td className="mono">{rt ? rt.cv : 0}</td>}
                      <td className="auto-db-desc">计数器当前计数值（可用于 CMP 比较）</td>
                    </tr>,
                  ];
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
