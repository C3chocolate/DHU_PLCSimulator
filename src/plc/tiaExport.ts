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

/** Build TIA Portal V14 compatible .xlsx workbook (with TIA_Version=1.0 custom property) */
function buildTiaTagWorkbook(tags: PlcTag[]): XLSX.WorkBook {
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
  // Required by TIA Portal V14 SP1+ to avoid "Missing version ID in the properties of the XLSX file"
  wb.Custprops = { TIA_Version: '1.0' };
  XLSX.utils.book_append_sheet(wb, ws, 'PLC Tags');
  return wb;
}

/** Export tags to TIA Portal V14 compatible .xlsx (Sheet: "PLC Tags") */
export function exportTagsToTiaXlsx(tags: PlcTag[], projectName: string): void {
  const wb = buildTiaTagWorkbook(tags);
  XLSX.writeFile(wb, `${projectName || 'PLC'}_TIA_Tags.xlsx`);
}

function buildTiaXlsxBytes(tags: PlcTag[]): Uint8Array {
  const wb = buildTiaTagWorkbook(tags);
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  return new Uint8Array(out);
}

/** Build STEP 7 / TIA Portal V14 .sdf symbol table text */
export function exportTagsToSdf(tags: PlcTag[]): string {
  const esc = (s: string) => `"${String(s || '').replace(/"/g, '""')}"`;
  const lines = tags.map((t) =>
    [
      esc(t.name),
      esc(normalizeAddress(t.address).replace(/^%/, '')),
      esc((t.dataType || 'Bool').toUpperCase()),
      esc(t.comment || ''),
    ].join(',')
  );
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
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


// ============================================================================
// 3. TIA Portal V14 (S7-300) AWL (STL -> LAD) External Source Exporter
// ============================================================================

function normalizeNetworksForLad(networks: LadNetwork[]): LadNetwork[] {
  const out: LadNetwork[] = [];
  for (const net of networks) {
    const nodes = net.nodes || [];
    const hoisted: LadNetwork[] = [];

    const transformNodes = (list: LadNode[], prefixNodes: LadNode[]): LadNode[] => {
      const result: LadNode[] = [];
      const runningPrefix = [...prefixNodes];
      for (const n of list) {
        if (n.kind === 'branch') {
          const newBranches = n.branches.map((sub) => {
            const subRes: LadNode[] = [];
            const subPrefix = [...runningPrefix];
            for (const sn of sub) {
              if (sn.kind === 'timer') {
                hoisted.push({
                  id: `${net.id}_tmr_${sn.dbName}`,
                  title: `${net.title || '程序段'} - 定时器 ${sn.dbName}`,
                  comment: '由并联支路自动拆分以兼容 S7-300 梯形图 (LAD) 转换',
                  nodes: [...subPrefix, sn],
                });
                const qContact: LadNode = {
                  id: `${sn.id}_q`,
                  kind: 'contact',
                  type: 'NO',
                  operand: `${sn.dbName}.Q`,
                };
                subRes.push(qContact);
                subPrefix.push(qContact);
              } else {
                subRes.push(sn);
                if (sn.kind === 'contact' || sn.kind === 'compare') {
                  subPrefix.push(sn);
                }
              }
            }
            return subRes;
          });
          result.push({ ...n, branches: newBranches });
        } else {
          result.push(n);
          if (n.kind === 'contact' || n.kind === 'compare') {
            runningPrefix.push(n);
          }
        }
      }
      return result;
    };

    const transformed = transformNodes(nodes, []);
    for (const h of hoisted) out.push(h);
    out.push({ ...net, nodes: transformed });
  }
  return out;
}

function emitConditionAwl(
  nodes: LadNode[],
  tags: PlcTag[],
  lines: string[],
  useOrOp = false
): void {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const opPrefix = i === 0 && useOrOp ? 'O' : 'A';

    if (n.kind === 'contact') {
      const sym = formatSclOperand(n.operand, tags);
      if (n.type === 'NO') {
        lines.push(`      ${opPrefix.padEnd(5, ' ')} ${sym};`);
      } else if (n.type === 'NC') {
        lines.push(`      ${(opPrefix + 'N').padEnd(5, ' ')} ${sym};`);
      } else {
        lines.push(`      ${opPrefix.padEnd(5, ' ')} ${sym};`);
      }
    } else if (n.kind === 'branch') {
      const branches = n.branches.filter((b) => b.length > 0);
      if (branches.length === 0) continue;
      if (branches.length === 1) {
        emitConditionAwl(branches[0], tags, lines, i === 0 && useOrOp);
        continue;
      }

      const allSingleContacts = branches.every(
        (b) =>
          b.length === 1 &&
          b[0].kind === 'contact' &&
          (b[0].type === 'NO' || b[0].type === 'NC')
      );

      lines.push(`      ${opPrefix}(    ;`);
      if (allSingleContacts) {
        for (const b of branches) {
          const c = b[0];
          if (c.kind !== 'contact') continue;
          const sym = formatSclOperand(c.operand, tags);
          const mnem = c.type === 'NC' ? 'ON' : 'O';
          lines.push(`      ${mnem.padEnd(5, ' ')} ${sym};`);
        }
      } else {
        branches.forEach((b, bIdx) => {
          const isSingleContact =
            b.length === 1 &&
            b[0].kind === 'contact' &&
            (b[0].type === 'NO' || b[0].type === 'NC');
          if (bIdx === 0) {
            emitConditionAwl(b, tags, lines, false);
          } else if (isSingleContact && b[0].kind === 'contact') {
            const sym = formatSclOperand(b[0].operand, tags);
            const mnem = b[0].type === 'NC' ? 'ON' : 'O';
            lines.push(`      ${mnem.padEnd(5, ' ')} ${sym};`);
          } else {
            lines.push('      O     ;');
            emitConditionAwl(b, tags, lines, false);
          }
        });
      }
      lines.push('      )     ;');
    }
  }
}

function emitNetworkAwl(net: LadNetwork, tags: PlcTag[], blocks: ProgramBlock[]): string {
  const lines: string[] = [];
  lines.push('NETWORK');
  lines.push(`TITLE = ${net.title || ''}`);
  if (net.comment) {
    for (const cLine of String(net.comment).split(/\r?\n/)) {
      lines.push(`// ${cLine}`);
    }
  }

  const nodes = net.nodes || [];
  if (nodes.length === 0) {
    lines.push('      NOP   0;');
    return lines.join('\r\n');
  }

  const condNodes: LadNode[] = [];
  const actNodes: LadNode[] = [];
  for (const n of nodes) {
    if (n.kind === 'contact' || n.kind === 'branch' || n.kind === 'compare') {
      condNodes.push(n);
    } else {
      actNodes.push(n);
    }
  }

  if (condNodes.length > 0) {
    emitConditionAwl(condNodes, tags, lines);
  } else if (actNodes.length > 0 && actNodes[0].kind === 'coil') {
    lines.push('      SET   ;');
  }

  for (const act of actNodes) {
    if (act.kind === 'coil') {
      const sym = formatSclOperand(act.operand, tags);
      if (act.type === 'OUT') {
        lines.push(`      =     ${sym};`);
      } else if (act.type === 'OUT_NOT') {
        lines.push('      NOT   ;');
        lines.push(`      =     ${sym};`);
      } else if (act.type === 'SET') {
        lines.push(`      S     ${sym};`);
      } else if (act.type === 'RESET') {
        lines.push(`      R     ${sym};`);
      }
    } else if (act.kind === 'timer') {
      const db = `"${(act.dbName || 'T1').trim()}"`;
      const pt = (act.pt || 'T#1S').trim().toUpperCase();
      const fnName = act.type || 'TON';
      const callParams = ['       IN := L 20.0', `       PT := ${pt}`];
      if (act.etOperand?.trim()) {
        callParams.push(`       ET := ${formatSclOperand(act.etOperand, tags)}`);
      }
      lines.push('      =     L 20.0;');
      lines.push('      BLD   103;');
      lines.push(`      CALL  ${fnName} , ${db} (`);
      lines.push(callParams.join(',\r\n') + ');');
      lines.push('      NOP   0;');
    } else if (act.kind === 'call') {
      const target = blocks.find((b) => b.id === act.blockId);
      if (target) {
        lines.push(`      CALL  FC ${target.number};`);
      }
    }
  }

  return lines.join('\r\n');
}

export function exportProjectToAwl(project: PlcProject): string {
  const parts: string[] = [];
  const name = project.name || 'PLC_Project';
  parts.push('// =========================================================================');
  parts.push('// TIA Portal V14 (S7-300 / CPU 314C-2 PN/DP) 外部源文件 (.awl)');
  parts.push(`// 项目名称: ${name}`);
  parts.push('// 使用步骤:');
  parts.push(`//   1. 先导入 "${name}_变量表.xlsx" (或 .sdf) 到「默认变量表」`);
  parts.push('//   2. 在左侧项目树展开「外部源文件」->「添加新外部文件」选择本 .awl 文件');
  parts.push('//   3. 右键本 .awl 文件 ->「从源生成块」');
  parts.push('//   4. 右键生成的 OB1 / OB100 ->「切换编程语言」->「LAD」，即可转为梯形图！');
  parts.push('// =========================================================================');
  parts.push('');

  const dbs = collectDbInstances(project.blocks);
  for (const inst of dbs) {
    parts.push(`DATA_BLOCK "${inst.dbName}"`);
    parts.push(`TITLE = ${inst.type} Instance DB`);
    parts.push('VERSION : 0.1');
    parts.push(inst.type);
    parts.push('BEGIN');
    parts.push('END_DATA_BLOCK');
    parts.push('');
  }

  const fcs = project.blocks.filter((b) => b.type === 'FC');
  for (const fc of fcs) {
    const nets = normalizeNetworksForLad(fc.networks);
    parts.push(`FUNCTION FC ${fc.number} : VOID`);
    parts.push(`TITLE = "${fc.name}"`);
    parts.push('VERSION : 0.1');
    parts.push('BEGIN');
    for (const net of nets) {
      parts.push(emitNetworkAwl(net, project.tags, project.blocks));
    }
    parts.push('END_FUNCTION');
    parts.push('');
  }

  const ob100 = project.blocks.find((b) => b.type === 'OB100');
  if (ob100 && ob100.networks.some((n) => n.nodes.length > 0)) {
    const nets = normalizeNetworksForLad(ob100.networks);
    parts.push('ORGANIZATION_BLOCK OB 100');
    parts.push(`TITLE = "Complete Restart - ${name}"`);
    parts.push('VERSION : 0.1');
    parts.push('VAR_TEMP');
    parts.push('  OB100_EV_CLASS : BYTE ;');
    parts.push('  OB100_STRTUP : BYTE ;');
    parts.push('  OB100_PRIORITY : BYTE ;');
    parts.push('  OB100_OB_NUMBR : BYTE ;');
    parts.push('  OB100_RESERVED_1 : BYTE ;');
    parts.push('  OB100_RESERVED_2 : BYTE ;');
    parts.push('  OB100_STOP : WORD ;');
    parts.push('  OB100_STRT_INFO : DWORD ;');
    parts.push('  OB100_DATE_TIME : DATE_AND_TIME ;');
    parts.push('END_VAR');
    parts.push('BEGIN');
    for (const net of nets) {
      parts.push(emitNetworkAwl(net, project.tags, project.blocks));
    }
    parts.push('END_ORGANIZATION_BLOCK');
    parts.push('');
  }

  const ob1 = project.blocks.find((b) => b.type === 'OB1');
  if (ob1) {
    const nets = normalizeNetworksForLad(ob1.networks);
    parts.push('ORGANIZATION_BLOCK OB 1');
    parts.push(`TITLE = "Main Program Sweep (Cycle) - ${name}"`);
    parts.push('VERSION : 0.1');
    parts.push('VAR_TEMP');
    parts.push('  OB1_EV_CLASS : BYTE ;');
    parts.push('  OB1_SCAN_1 : BYTE ;');
    parts.push('  OB1_PRIORITY : BYTE ;');
    parts.push('  OB1_OB_NUMBR : BYTE ;');
    parts.push('  OB1_RESERVED_1 : BYTE ;');
    parts.push('  OB1_RESERVED_2 : BYTE ;');
    parts.push('  OB1_PREV_CYCLE : INT ;');
    parts.push('  OB1_MIN_CYCLE : INT ;');
    parts.push('  OB1_MAX_CYCLE : INT ;');
    parts.push('  OB1_DATE_TIME : DATE_AND_TIME ;');
    parts.push('END_VAR');
    parts.push('BEGIN');
    for (const net of nets) {
      parts.push(emitNetworkAwl(net, project.tags, project.blocks));
    }
    parts.push('END_ORGANIZATION_BLOCK');
    parts.push('');
  }

  return parts.join('\r\n');
}

// ============================================================================
// 4. Standalone Offline Visual LAD + Tag Table HTML Generator
// ============================================================================

function escHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function measureNode(node: LadNode): { w: number; h: number } {
  if (node.kind === 'contact' || node.kind === 'coil') return { w: 108, h: 66 };
  if (node.kind === 'timer' || node.kind === 'counter') return { w: 148, h: 96 };
  if (node.kind === 'branch') {
    const subMetrics = node.branches.map((b) => measureSeries(b));
    const maxW = Math.max(...subMetrics.map((m) => m.w), 80);
    const totalH =
      subMetrics.reduce((acc, m) => acc + m.h, 0) +
      Math.max(0, subMetrics.length - 1) * 14;
    return { w: maxW + 36, h: totalH };
  }
  return { w: 108, h: 66 };
}

function measureSeries(nodes: LadNode[]): { w: number; h: number } {
  if (!nodes.length) return { w: 60, h: 66 };
  let w = 0;
  let h = 66;
  for (const n of nodes) {
    const m = measureNode(n);
    w += m.w;
    if (m.h > h) h = m.h;
  }
  return { w, h };
}

function renderNodeSvg(
  node: LadNode,
  x: number,
  y: number,
  boxW: number,
  wireY: number,
  tags: PlcTag[]
): string {
  const parts: string[] = [];
  const addrOf = (op: string) => {
    const clean = stripQuotes(op);
    const found = tags.find((t) => t.name === clean);
    return found ? normalizeAddress(found.address) : '';
  };

  if (node.kind === 'contact') {
    const cx = x + boxW / 2;
    const label = escHtml(node.operand);
    const addr = escHtml(addrOf(node.operand));
    parts.push(`<line x1="${x}" y1="${wireY}" x2="${cx - 12}" y2="${wireY}" stroke="#1e293b" stroke-width="2"/>`);
    parts.push(`<line x1="${cx + 12}" y1="${wireY}" x2="${x + boxW}" y2="${wireY}" stroke="#1e293b" stroke-width="2"/>`);
    parts.push(`<line x1="${cx - 12}" y1="${wireY - 12}" x2="${cx - 12}" y2="${wireY + 12}" stroke="#1e293b" stroke-width="2.2"/>`);
    parts.push(`<line x1="${cx + 12}" y1="${wireY - 12}" x2="${cx + 12}" y2="${wireY + 12}" stroke="#1e293b" stroke-width="2.2"/>`);
    if (node.type === 'NC') {
      parts.push(`<line x1="${cx - 9}" y1="${wireY + 10}" x2="${cx + 9}" y2="${wireY - 10}" stroke="#dc2626" stroke-width="2"/>`);
    } else if (node.type === 'P' || node.type === 'N') {
      parts.push(`<text x="${cx}" y="${wireY + 4}" text-anchor="middle" font-size="11" font-weight="700" fill="#0369a1">${node.type}</text>`);
    }
    parts.push(`<text x="${cx}" y="${wireY - 18}" text-anchor="middle" font-size="12" font-weight="600" fill="#0f172a">${label}</text>`);
    if (addr) {
      parts.push(`<text x="${cx}" y="${wireY + 25}" text-anchor="middle" font-size="10" fill="#64748b">${addr}</text>`);
    }
  } else if (node.kind === 'coil') {
    const cx = x + boxW / 2;
    const label = escHtml(node.operand);
    const addr = escHtml(addrOf(node.operand));
    parts.push(`<line x1="${x}" y1="${wireY}" x2="${cx - 14}" y2="${wireY}" stroke="#1e293b" stroke-width="2"/>`);
    parts.push(`<line x1="${cx + 14}" y1="${wireY}" x2="${x + boxW}" y2="${wireY}" stroke="#1e293b" stroke-width="2"/>`);
    parts.push(`<path d="M ${cx - 10} ${wireY - 12} A 14 14 0 0 0 ${cx - 10} ${wireY + 12}" fill="none" stroke="#0369a1" stroke-width="2.2"/>`);
    parts.push(`<path d="M ${cx + 10} ${wireY - 12} A 14 14 0 0 1 ${cx + 10} ${wireY + 12}" fill="none" stroke="#0369a1" stroke-width="2.2"/>`);
    if (node.type === 'SET') {
      parts.push(`<text x="${cx}" y="${wireY + 4}" text-anchor="middle" font-size="12" font-weight="700" fill="#0369a1">S</text>`);
    } else if (node.type === 'RESET') {
      parts.push(`<text x="${cx}" y="${wireY + 4}" text-anchor="middle" font-size="12" font-weight="700" fill="#dc2626">R</text>`);
    } else if (node.type === 'OUT_NOT') {
      parts.push(`<text x="${cx}" y="${wireY + 4}" text-anchor="middle" font-size="12" font-weight="700" fill="#dc2626">/</text>`);
    }
    parts.push(`<text x="${cx}" y="${wireY - 18}" text-anchor="middle" font-size="12" font-weight="700" fill="#0369a1">${label}</text>`);
    if (addr) {
      parts.push(`<text x="${cx}" y="${wireY + 25}" text-anchor="middle" font-size="10" fill="#64748b">${addr}</text>`);
    }
  } else if (node.kind === 'timer') {
    const bx = x + 16;
    const bw = boxW - 32;
    const by = wireY - 22;
    const bh = 62;
    parts.push(`<line x1="${x}" y1="${wireY}" x2="${bx}" y2="${wireY}" stroke="#1e293b" stroke-width="2"/>`);
    parts.push(`<line x1="${bx + bw}" y1="${wireY}" x2="${x + boxW}" y2="${wireY}" stroke="#1e293b" stroke-width="2"/>`);
    parts.push(`<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="4" fill="#eff6ff" stroke="#1d4ed8" stroke-width="2"/>`);
    parts.push(`<text x="${bx + bw / 2}" y="${by - 6}" text-anchor="middle" font-size="11" font-weight="700" fill="#1d4ed8">${escHtml(node.dbName)}</text>`);
    parts.push(`<text x="${bx + bw / 2}" y="${by + 16}" text-anchor="middle" font-size="12" font-weight="700" fill="#1e3a8a">${escHtml(node.type || 'TON')}</text>`);
    parts.push(`<text x="${bx + 6}" y="${wireY + 4}" font-size="10" fill="#334155">IN</text>`);
    parts.push(`<text x="${bx + bw - 16}" y="${wireY + 4}" font-size="10" fill="#334155">Q</text>`);
    parts.push(`<text x="${bx + 6}" y="${by + 48}" font-size="10" fill="#0f766e">PT: ${escHtml(node.pt)}</text>`);
  } else if (node.kind === 'branch') {
    const subMetrics = node.branches.map((b) => measureSeries(b));
    const leftX = x + 18;
    const rightX = x + boxW - 18;
    parts.push(`<line x1="${x}" y1="${wireY}" x2="${leftX}" y2="${wireY}" stroke="#1e293b" stroke-width="2"/>`);
    parts.push(`<line x1="${rightX}" y1="${wireY}" x2="${x + boxW}" y2="${wireY}" stroke="#1e293b" stroke-width="2"/>`);

    let curY = y;
    const branchWireYs: number[] = [];
    node.branches.forEach((sub, idx) => {
      const sm = subMetrics[idx];
      const bWireY = curY + 34;
      branchWireYs.push(bWireY);
      let sx = leftX;
      for (const sn of sub) {
        const nm = measureNode(sn);
        parts.push(renderNodeSvg(sn, sx, curY, nm.w, bWireY, tags));
        sx += nm.w;
      }
      if (sx < rightX) {
        parts.push(`<line x1="${sx}" y1="${bWireY}" x2="${rightX}" y2="${bWireY}" stroke="#1e293b" stroke-width="2"/>`);
      }
      curY += sm.h + 14;
    });

    if (branchWireYs.length > 0) {
      const topY = Math.min(wireY, ...branchWireYs);
      const botY = Math.max(wireY, ...branchWireYs);
      parts.push(`<line x1="${leftX}" y1="${topY}" x2="${leftX}" y2="${botY}" stroke="#1e293b" stroke-width="2"/>`);
      parts.push(`<line x1="${rightX}" y1="${topY}" x2="${rightX}" y2="${botY}" stroke="#1e293b" stroke-width="2"/>`);
    }
  }
  return parts.join('\n');
}

function renderNetworkSvg(net: LadNetwork, tags: PlcTag[]): string {
  const nodes = net.nodes || [];
  if (!nodes.length) {
    return `<svg width="360" height="44"><line x1="16" y1="6" x2="16" y2="38" stroke="#0f172a" stroke-width="3"/><text x="32" y="26" font-size="12" fill="#94a3b8">(空程序段)</text></svg>`;
  }
  const m = measureSeries(nodes);
  const padX = 24;
  const padTop = 12;
  const svgW = Math.max(680, m.w + padX * 2 + 20);
  const svgH = m.h + padTop + 18;
  const wireY = padTop + 34;

  const parts: string[] = [];
  parts.push(`<line x1="${padX}" y1="${padTop}" x2="${padX}" y2="${svgH - 10}" stroke="#0f172a" stroke-width="3.5"/>`);

  let curX = padX;
  for (const n of nodes) {
    const nm = measureNode(n);
    parts.push(renderNodeSvg(n, curX, padTop, nm.w, wireY, tags));
    curX += nm.w;
  }

  if (curX < svgW - padX) {
    parts.push(`<line x1="${curX}" y1="${wireY}" x2="${svgW - padX}" y2="${wireY}" stroke="#cbd5e1" stroke-width="1.5" stroke-dasharray="4 4"/>`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}">${parts.join('\n')}</svg>`;
}

export function exportProjectToVisualHtml(project: PlcProject): string {
  const name = project.name || 'PLC_Project';
  const tagRows = project.tags
    .map(
      (t, i) => `<tr>
        <td>${i + 1}</td>
        <td><strong>${escHtml(t.name)}</strong></td>
        <td><code>${escHtml(t.dataType || 'Bool')}</code></td>
        <td><code>${escHtml(normalizeAddress(t.address))}</code></td>
        <td>${escHtml(t.comment || '')}</td>
      </tr>`
    )
    .join('\n');

  const blockSections = project.blocks
    .map((b) => {
      const normNets = normalizeNetworksForLad(b.networks || []);
      const netCards = normNets
        .map(
          (net, idx) => `<div class="net-card">
            <div class="net-head">程序段 ${idx + 1}：${escHtml(net.title || '')}${net.comment ? ` <span class="net-cmt">— ${escHtml(net.comment)}</span>` : ''}</div>
            <div class="net-body">${renderNetworkSvg(net, project.tags)}</div>
          </div>`
        )
        .join('\n');
      return `<section>
        <h2>${escHtml(b.type)} — ${escHtml(b.name)}</h2>
        ${netCards}
      </section>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<title>${escHtml(name)} — LAD 梯形图与符号表</title>
<style>
  body { font-family: "Microsoft YaHei", "Segoe UI", sans-serif; margin: 24px auto; max-width: 1120px; color: #0f172a; background: #f8fafc; padding: 0 16px; }
  h1 { border-bottom: 2px solid #0284c7; padding-bottom: 8px; }
  h2 { margin-top: 28px; color: #0369a1; }
  table { width: 100%; border-collapse: collapse; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,.08); margin-bottom: 24px; }
  th, td { border: 1px solid #cbd5e1; padding: 8px 12px; text-align: left; font-size: 14px; }
  th { background: #e2e8f0; }
  code { background: #f1f5f9; padding: 2px 6px; border-radius: 4px; font-family: Consolas, monospace; }
  .net-card { background: #fff; border: 1px solid #cbd5e1; border-radius: 6px; margin-bottom: 16px; overflow-x: auto; }
  .net-head { background: #f1f5f9; padding: 8px 14px; font-weight: 600; font-size: 14px; border-bottom: 1px solid #e2e8f0; }
  .net-cmt { font-weight: 400; color: #64748b; }
  .net-body { padding: 10px 14px; }
  @media print { body { background: #fff; } .net-card { break-inside: avoid; } }
</style>
</head>
<body>
  <h1>${escHtml(name)} — TIA Portal V14 (S7-300) LAD 梯形图与符号表</h1>
  <h2>一、PLC 符号表（默认变量表）</h2>
  <table>
    <thead><tr><th>#</th><th>名称 (Name)</th><th>数据类型</th><th>逻辑地址</th><th>注释</th></tr></thead>
    <tbody>${tagRows}</tbody>
  </table>
  <h2>二、LAD 梯形图程序（与 .awl 导出完全一致）</h2>
  ${blockSections}
</body>
</html>`;
}

// ============================================================================
// 5. Pure-TS ZIP Builder (Store Mode + UTF-8 Flag) & One-Click TIA Package
// ============================================================================

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

function buildZipBlob(entries: ZipEntryInput[]): Blob {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);
    const size = data.length;

    // Local File Header (30 bytes + name)
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);      // version needed
    lv.setUint16(6, 0x0800, true);  // UTF-8 filename flag
    lv.setUint16(8, 0, true);       // store (no compression)
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lfh.set(nameBytes, 30);

    localParts.push(lfh, data);

    // Central Directory Header (46 bytes + name)
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);  // UTF-8 filename flag
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);

    centralParts.push(cdh);
    offset += lfh.length + data.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const blobParts: BlobPart[] = [
    ...localParts.map((u) => new Uint8Array(u)),
    ...centralParts.map((u) => new Uint8Array(u)),
    new Uint8Array(eocd),
  ];
  return new Blob(blobParts, { type: 'application/zip' });
}

export function buildTiaReadmeTxt(projectName: string): string {
  const name = projectName || 'PLC_Project';
  return [
    `========================================================================`,
    `  ${name} — 西门子 TIA Portal V14 (S7-300) 离线导入说明`,
    `========================================================================`,
    ``,
    `一、压缩包内文件说明`,
    `  1. ${name}_变量表.xlsx      — 博途 V14 PLC 变量表（已含 TIA_Version=1.0 属性）`,
    `  2. ${name}_变量表.sdf       — 备用变量表（若 .xlsx 导入提示格式不符时使用）`,
    `  3. ${name}_LAD可切换.awl    — 【主力】S7-300 外部源文件，生成块后可一键转 LAD 梯形图`,
    `  4. ${name}_备用.scl         — 【备用】SCL 源文件（不可转 LAD，仅作兜底用）`,
    `  5. ${name}_梯形图与符号表.html — 离线梯形图与符号表高清预览（浏览器直接打开）`,
    `  6. ${name}.json             — 网页仿真器工程备份文件`,
    ``,
    `二、TIA Portal V14 导入步骤（约 1 分钟）`,
    `  第 1 步：打开 TIA Portal V14，新建或打开已组态好 CPU 314C-2 PN/DP 的项目。`,
    `  第 2 步：导入符号表`,
    `          左侧项目树展开「PLC_1」->「PLC 变量」-> 双击打开「默认变量表」`,
    `          -> 点击工具栏「导入」图标 -> 选择「${name}_变量表.xlsx」导入。`,
    `          （如遇版本提示，在文件类型下拉框改为 .sdf，导入「${name}_变量表.sdf」）`,
    `  第 3 步：添加外部源文件`,
    `          左侧项目树展开「外部源文件」-> 双击「添加新外部文件」`,
    `          -> 选择「${name}_LAD可切换.awl」。`,
    `  第 4 步：从源生成程序块`,
    `          右键刚添加的「${name}_LAD可切换.awl」-> 点击「从源生成块」`,
    `          -> 弹出覆盖确认时点「确定」，将自动生成定时器 DB、OB100、OB1。`,
    `  第 5 步：切换为 LAD 梯形图`,
    `          在「程序块」中右键「OB1」（及「OB100」如有）`,
    `          -> 选择「切换编程语言」->「LAD」，即可看到完整可编辑的梯形图！`,
    `  第 6 步：点击工具栏「编译」确认 0 错误后，即可下载到 PLC 或 PLCSIM 运行。`,
    ``,
    `三、常见问题`,
    `  Q: 为什么没有直接生成 .ap14 文件？`,
    `  A: .ap14 实际数据存储在西门子私有二进制库 PEData.plf 中，必须在装有`,
    `     TIA Portal 的电脑上由博途自身生成。按上述步骤导入后点保存即可得到 .ap14。`,
    ``,
    `  Q: 某个含 TON 定时器的程序段没有自动转成 LAD 怎么办？`,
    `  A: 其余纯逻辑程序段会自动转为 LAD；该段可对照「${name}_梯形图与符号表.html」`,
    `     手动拖入一个 TON 框并填好对应 DB 名与 PT 时间即可。`,
    `========================================================================`,
  ].join('\r\n');
}

export interface TiaZipExportResult {
  zipFileName: string;
  files: string[];
}

export function exportTiaProjectZip(project: PlcProject): TiaZipExportResult {
  const safeName = (project.name || 'PLC_Project').trim().replace(/[\\/:*?"<>|]/g, '_');
  const enc = new TextEncoder();
  const toUtf8Bom = (s: string) => enc.encode('\uFEFF' + s.replace(/^\uFEFF/, ''));

  const entries: ZipEntryInput[] = [
    {
      name: `${safeName}/导入说明.txt`,
      data: toUtf8Bom(buildTiaReadmeTxt(safeName)),
    },
    {
      name: `${safeName}/${safeName}_变量表.xlsx`,
      data: buildTiaXlsxBytes(project.tags),
    },
    {
      name: `${safeName}/${safeName}_变量表.sdf`,
      data: toUtf8Bom(exportTagsToSdf(project.tags)),
    },
    {
      name: `${safeName}/${safeName}_LAD可切换.awl`,
      data: toUtf8Bom(exportProjectToAwl(project)),
    },
    {
      name: `${safeName}/${safeName}_备用.scl`,
      data: toUtf8Bom(exportProjectToScl(project)),
    },
    {
      name: `${safeName}/${safeName}_梯形图与符号表.html`,
      data: enc.encode(exportProjectToVisualHtml(project)),
    },
    {
      name: `${safeName}/${safeName}.json`,
      data: enc.encode(JSON.stringify(project, null, 2)),
    },
  ];

  const zipBlob = buildZipBlob(entries);
  const zipFileName = `${safeName}_TIA_V14导入包.zip`;
  const url = URL.createObjectURL(zipBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = zipFileName;
  a.click();
  URL.revokeObjectURL(url);

  return {
    zipFileName,
    files: entries.map((e) => e.name),
  };
}
