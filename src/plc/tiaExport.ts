import * as XLSX from 'xlsx';
import { normalizeAddress, stripQuotes } from './address';
import { collectDbInstances, genId } from './treeOps';
import { DataType, LadNetwork, LadNode, PlcProject, PlcTag, ProgramBlock } from './types';

// ============================================================================
// 1. TIA Portal V14 External Source (.scl) Exporter
// ============================================================================

function formatSclOperand(raw: string, tags: PlcTag[]): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'FALSE';

  // Member access e.g. T1.Q, C1.CV, "T1".Q
  const mem = trimmed.match(/^"?([^".]+)"?\.(Q|ET|CV)$/i);
  if (mem) {
    return `"${mem[1]}".${mem[2].toUpperCase()}`;
  }

  // Integer or TIME literal
  if (/^-?\d+$/.test(trimmed) || /^T#/i.test(trimmed)) {
    return trimmed;
  }

  // Check if matches a tag name or address in the tag table
  const clean = stripQuotes(trimmed);
  const byName = tags.find((t) => t.name.toLowerCase() === clean.toLowerCase());
  if (byName) return `"${byName.name}"`;

  const norm = normalizeAddress(clean);
  const byAddr = tags.find(
    (t) => normalizeAddress(t.address).toUpperCase() === norm.toUpperCase()
  );
  if (byAddr) return `"${byAddr.name}"`;

  // Direct S7 address (%I136.0, %Q136.0, %M100.0, %MW10)
  return norm;
}

function sclCompareOp(op: string): string {
  if (op === '==') return '=';
  if (op === '!=') return '<>';
  return op;
}

interface SclEmitContext {
  tags: PlcTag[];
  blocks: ProgramBlock[];
  lines: string[];
  edgeCounter: number;
}

function emitSeriesScl(
  nodes: LadNode[],
  inExpr: string,
  ctx: SclEmitContext,
  indent = '    '
): string {
  let expr = inExpr;

  for (const node of nodes) {
    switch (node.kind) {
      case 'contact': {
        const op = formatSclOperand(node.operand, ctx.tags);
        if (node.type === 'NO') {
          expr = expr === 'TRUE' ? op : `(${expr}) AND ${op}`;
        } else if (node.type === 'NC') {
          expr = expr === 'TRUE' ? `NOT ${op}` : `(${expr}) AND NOT ${op}`;
        } else if (node.type === 'P' || node.type === 'N') {
          ctx.edgeCounter += 1;
          const idx = ctx.edgeCounter;
          const edgeCond =
            node.type === 'P'
              ? `${op} AND NOT %M250.${(idx - 1) % 8}`
              : `NOT ${op} AND %M250.${(idx - 1) % 8}`;
          ctx.lines.push(
            `${indent}// ${node.type === 'P' ? '上升沿' : '下降沿'}检测 (${op}) — 使用 %M250.${(idx - 1) % 8} 暂存上一周期状态`
          );
          ctx.lines.push(`${indent}#_edge_${idx} := (${expr}) AND (${edgeCond});`);
          ctx.lines.push(`${indent}%M250.${(idx - 1) % 8} := ${op};`);
          expr = `#_edge_${idx}`;
        }
        break;
      }

      case 'compare': {
        const v1 = formatSclOperand(node.in1, ctx.tags);
        const v2 = formatSclOperand(node.in2, ctx.tags);
        const cmp = `(${v1} ${sclCompareOp(node.op)} ${v2})`;
        expr = expr === 'TRUE' ? cmp : `(${expr}) AND ${cmp}`;
        break;
      }

      case 'branch': {
        const branchExprs: string[] = [];
        for (const sub of node.branches) {
          const subOut = emitSeriesScl(sub, 'TRUE', ctx, indent);
          branchExprs.push(`(${subOut})`);
        }
        const combined =
          branchExprs.length > 1 ? `(${branchExprs.join(' OR ')})` : branchExprs[0] || 'TRUE';
        expr = expr === 'TRUE' ? combined : `(${expr}) AND ${combined}`;
        break;
      }

      case 'coil': {
        const op = formatSclOperand(node.operand, ctx.tags);
        if (node.type === 'OUT') {
          ctx.lines.push(`${indent}${op} := ${expr};`);
        } else if (node.type === 'OUT_NOT') {
          ctx.lines.push(`${indent}${op} := NOT (${expr});`);
        } else if (node.type === 'SET') {
          ctx.lines.push(`${indent}IF ${expr} THEN`);
          ctx.lines.push(`${indent}    ${op} := TRUE;`);
          ctx.lines.push(`${indent}END_IF;`);
        } else if (node.type === 'RESET') {
          ctx.lines.push(`${indent}IF ${expr} THEN`);
          ctx.lines.push(`${indent}    ${op} := FALSE;`);
          ctx.lines.push(`${indent}END_IF;`);
        }
        break;
      }

      case 'timer': {
        const db = `"${node.dbName.trim() || 'T1'}"`;
        const pt = node.pt.trim() || 'T#1s';
        const etPart = node.etOperand?.trim()
          ? `, ET => ${formatSclOperand(node.etOperand, ctx.tags)}`
          : '';
        ctx.lines.push(`${indent}${db}(IN := ${expr}, PT := ${pt}${etPart});`);
        expr = `${db}.Q`;
        break;
      }

      case 'counter': {
        const db = `"${node.dbName.trim() || 'C1'}"`;
        const inPin = node.type === 'CTU' ? 'CU' : 'CD';
        const rstPin = node.type === 'CTU' ? 'R' : 'LD';
        const rstVal = node.resetOperand.trim()
          ? formatSclOperand(node.resetOperand, ctx.tags)
          : 'FALSE';
        const cvPart = node.cvOperand?.trim()
          ? `, CV => ${formatSclOperand(node.cvOperand, ctx.tags)}`
          : '';
        ctx.lines.push(
          `${indent}${db}(${inPin} := ${expr}, ${rstPin} := ${rstVal}, PV := ${node.pv}${cvPart});`
        );
        expr = `${db}.Q`;
        break;
      }

      case 'move': {
        const src = formatSclOperand(node.inVal, ctx.tags);
        const dst = formatSclOperand(node.outVal, ctx.tags);
        ctx.lines.push(`${indent}IF ${expr} THEN`);
        ctx.lines.push(`${indent}    ${dst} := ${src};`);
        ctx.lines.push(`${indent}END_IF;`);
        break;
      }

      case 'call': {
        const target = ctx.blocks.find((b) => b.id === node.blockId);
        if (target) {
          ctx.lines.push(`${indent}IF ${expr} THEN`);
          ctx.lines.push(`${indent}    "${target.name}"();`);
          ctx.lines.push(`${indent}END_IF;`);
        }
        break;
      }
    }
  }

  return expr;
}

function emitBlockScl(block: ProgramBlock, project: PlcProject): string {
  const ctx: SclEmitContext = {
    tags: project.tags,
    blocks: project.blocks,
    lines: [],
    edgeCounter: 0,
  };

  block.networks.forEach((net: LadNetwork, i: number) => {
    ctx.lines.push(`    // ========== 程序段 ${i + 1}: ${net.title || ''} ==========`);
    if (net.comment) {
      ctx.lines.push(`    // ${net.comment}`);
    }
    if (net.nodes.length > 0) {
      emitSeriesScl(net.nodes, 'TRUE', ctx, '    ');
    }
    ctx.lines.push('');
  });

  const tempDecls: string[] = [];
  for (let i = 1; i <= ctx.edgeCounter; i++) {
    tempDecls.push(`        _edge_${i} : Bool;`);
  }

  let header = '';
  let footer = '';
  if (block.type === 'OB1' || block.type === 'OB100') {
    header = `ORGANIZATION_BLOCK "${block.name}"\nTITLE = ${block.type} - ${project.name}\nVERSION : 0.1`;
    footer = `END_ORGANIZATION_BLOCK`;
  } else {
    header = `FUNCTION "${block.name}" : Void\nTITLE = FC${block.number}\nVERSION : 0.1`;
    footer = `END_FUNCTION`;
  }

  const varTempSection =
    tempDecls.length > 0 ? `    VAR_TEMP\n${tempDecls.join('\n')}\n    END_VAR\n` : '';

  return `${header}\n${varTempSection}BEGIN\n${ctx.lines.join('\n')}${footer}\n`;
}

export function exportProjectToScl(project: PlcProject): string {
  const parts: string[] = [];
  parts.push(`// =========================================================================`);
  parts.push(`// 由 DHU_PLCSimulator 自动导出的西门子 TIA Portal V14 (S7-300) 外部源文件`);
  parts.push(`// 项目名称: ${project.name}`);
  parts.push(`// 导入步骤:`);
  parts.push(`//   1. 先在 TIA Portal V14「默认变量表」中导入对应的 .xlsx 变量表`);
  parts.push(`//   2. 在左侧项目树展开「外部源文件」->「添加新外部文件」选择本 .scl 文件`);
  parts.push(`//   3. 右键该 .scl 文件 ->「从源生成块」即可自动生成 DB / FC / OB100 / OB1`);
  parts.push(`// =========================================================================\n`);

  // 1. Instance Data Blocks for Timers & Counters
  const dbs = collectDbInstances(project.blocks);
  for (const inst of dbs) {
    parts.push(`DATA_BLOCK "${inst.dbName}"`);
    parts.push(`VERSION : 0.1`);
    parts.push(inst.type);
    parts.push(`BEGIN`);
    parts.push(`END_DATA_BLOCK\n`);
  }

  // 2. Custom FC blocks first so OB1 can call them
  const fcs = project.blocks.filter((b) => b.type === 'FC');
  for (const fc of fcs) {
    parts.push(emitBlockScl(fc, project));
  }

  // 3. Startup OB100 & Main OB1
  const ob100 = project.blocks.find((b) => b.type === 'OB100');
  if (ob100 && ob100.networks.some((n) => n.nodes.length > 0)) {
    parts.push(emitBlockScl(ob100, project));
  }

  const ob1 = project.blocks.find((b) => b.type === 'OB1');
  if (ob1) {
    parts.push(emitBlockScl(ob1, project));
  }

  return parts.join('\n');
}

// ============================================================================
// 2. TIA Portal V14 PLC Tag Table (.xlsx & .csv) Import / Export
// ============================================================================

/** Export tags to TIA Portal V14 compatible .xlsx (Sheet: "PLC Tags") */
export function exportTagsToTiaXlsx(tags: PlcTag[], projectName: string): void {
  const rows = tags.map((t) => ({
    Name: t.name,
    Path: 'Default tag table',
    'Data Type': t.dataType,
    'Logical Address': normalizeAddress(t.address),
    Comment: t.comment || '',
    'Hmi Visible': true,
    'Hmi Accessible': true,
    'Hmi Writeable': true,
    'Typeobject ID': '',
    'Version ID': '',
  }));

  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 20 },
    { wch: 18 },
    { wch: 12 },
    { wch: 16 },
    { wch: 26 },
    { wch: 12 },
    { wch: 14 },
    { wch: 14 },
    { wch: 14 },
    { wch: 12 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'PLC Tags');
  XLSX.writeFile(wb, `${projectName || 'PLC'}_TIA_Tags.xlsx`);
}

/** Export tags to UTF-8 BOM CSV */
export function exportTagsToCsv(tags: PlcTag[], projectName: string): void {
  const escapeCsv = (s: string) => {
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const header = ['Name', 'Data Type', 'Logical Address', 'Comment'];
  const lines = [
    header.join(','),
    ...tags.map((t) =>
      [t.name, t.dataType, normalizeAddress(t.address), t.comment || '']
        .map(escapeCsv)
        .join(',')
    ),
  ];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${projectName || 'PLC'}_Tags.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function normalizeDataType(raw: string): DataType {
  const up = raw.trim().toLowerCase();
  if (up === 'int' || up === 'dint' || up === 'word') return 'Int';
  if (up === 'time') return 'Time';
  return 'Bool';
}

/** Import PLC tags from TIA Portal V14 .xlsx or .csv file */
export async function importTagsFromSpreadsheet(file: File): Promise<PlcTag[]> {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array' });
  const sheetName =
    wb.SheetNames.find((n) => n.toLowerCase() === 'plc tags') || wb.SheetNames[0];
  if (!sheetName) return [];

  const ws = wb.Sheets[sheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, {
    defval: '',
  });

  const pick = (row: Record<string, unknown>, keys: string[]): string => {
    for (const k of Object.keys(row)) {
      const low = k.trim().toLowerCase();
      if (keys.includes(low)) return String(row[k] ?? '').trim();
    }
    return '';
  };

  const imported: PlcTag[] = [];
  for (const row of rawRows) {
    const name = pick(row, ['name', '名称', '名称 (name)', '变量名', 'symbol']);
    const addr = pick(row, [
      'logical address',
      'address',
      '地址',
      '地址 (address)',
      '逻辑地址',
    ]);
    if (!name && !addr) continue;

    const dtRaw = pick(row, ['data type', 'datatype', '数据类型', '类型']);
    const comment = pick(row, ['comment', '注释', '注释 (comment)', '备注']);

    imported.push({
      id: genId('tag'),
      name: name || addr,
      dataType: normalizeDataType(dtRaw),
      address: normalizeAddress(addr || '%M100.0'),
      comment,
    });
  }
  return imported;
}
