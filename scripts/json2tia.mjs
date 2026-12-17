#!/usr/bin/env node
/**
 * Convert DHU_PLCSimulator project JSON files into TIA Portal V14 (S7-300) offline import packs:
 *   - <name>_变量表.xlsx   (TIA V14 PLC Tags with TIA_Version=1.0 custom property)
 *   - <name>_变量表.sdf    (STEP 7 / TIA Portal V14 SDF symbol table backup)
 *   - <name>_LAD可切换.awl (S7-300 STL external source structured for 1-click STL->LAD switch)
 *   - <name>_备用.scl      (SCL external source fallback)
 *   - <name>_梯形图与符号表.html (Self-contained offline visual LAD + Tag Table viewer)
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const XLSX = require('../node_modules/xlsx');

// ============================================================================
// Address & Tag Helpers
// ============================================================================

function stripQuotes(s) {
  return String(s || '').trim().replace(/^"+|"+$/g, '');
}

function normalizeAddress(raw) {
  const s = stripQuotes(raw).toUpperCase().replace(/\s+/g, '');
  if (!s) return '';
  if (s.startsWith('%')) return s;
  if (/^[IQM](B|W|D)?\d+(\.\d+)?$/.test(s)) return `%${s}`;
  return s;
}

function formatS7Operand(raw, tags) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return 'FALSE';

  const mem = trimmed.match(/^"?([^".]+)"?\.(Q|ET|CV)$/i);
  if (mem) {
    return `"${mem[1]}".${mem[2].toUpperCase()}`;
  }
  if (/^-?\d+$/.test(trimmed) || /^T#/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }

  const clean = stripQuotes(trimmed);
  const byName = tags.find((t) => t.name.toLowerCase() === clean.toLowerCase());
  if (byName) return `"${byName.name}"`;

  const norm = normalizeAddress(clean);
  const byAddr = tags.find(
    (t) => normalizeAddress(t.address).toUpperCase() === norm.toUpperCase()
  );
  if (byAddr) return `"${byAddr.name}"`;

  return norm;
}

function collectTimerCounterDbs(blocks) {
  const seen = new Map();
  function walk(nodes) {
    for (const n of nodes) {
      if (n.kind === 'timer') {
        const dbName = (n.dbName || 'T1').trim();
        if (!seen.has(dbName)) seen.set(dbName, { dbName, type: n.type || 'TON' });
      } else if (n.kind === 'counter') {
        const dbName = (n.dbName || 'C1').trim();
        if (!seen.has(dbName)) seen.set(dbName, { dbName, type: n.type || 'CTU' });
      } else if (n.kind === 'branch') {
        for (const sub of n.branches) walk(sub);
      }
    }
  }
  for (const b of blocks) {
    for (const net of b.networks || []) {
      walk(net.nodes || []);
    }
  }
  return Array.from(seen.values());
}

// ============================================================================
// 1. S7-300 AWL (STL) Generator — Canonical STL-to-LAD Structure
// ============================================================================

/**
 * Hoist any timer node that sits inside a parallel branch into its own preceding
 * network so every network compiles cleanly and switches to LAD in TIA Portal V14.
 */
function normalizeNetworksForLad(networks) {
  const out = [];
  for (const net of networks) {
    const nodes = net.nodes || [];
    const hoisted = [];

    function transformNodes(list, prefixNodes) {
      const result = [];
      const runningPrefix = [...prefixNodes];
      for (const n of list) {
        if (n.kind === 'branch') {
          const newBranches = n.branches.map((sub) => {
            const subRes = [];
            const subPrefix = [...runningPrefix];
            for (const sn of sub) {
              if (sn.kind === 'timer') {
                hoisted.push({
                  id: `${net.id}_tmr_${sn.dbName}`,
                  title: `${net.title || '程序段'} - 定时器 ${sn.dbName}`,
                  comment: `由并联支路自动拆分以兼容 S7-300 梯形图 (LAD) 转换`,
                  nodes: [...subPrefix, sn],
                });
                const qContact = {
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
    }

    const transformed = transformNodes(nodes, []);
    for (const h of hoisted) out.push(h);
    out.push({ ...net, nodes: transformed });
  }
  return out;
}

/**
 * Emit a contact/branch boolean chain in canonical S7-300 STL that converts 1:1 to LAD.
 * @param {Array} nodes - condition nodes (contact, branch)
 * @param {Array} tags
 * @param {boolean} isOrSingle - true when emitting a single-element branch after first branch
 * @param {boolean} isFirstBranch - true for first branch in an OR group
 */
function emitConditionAwl(nodes, tags, lines, { useOrOp = false } = {}) {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const opPrefix = i === 0 && useOrOp ? 'O' : 'A';

    if (n.kind === 'contact') {
      const sym = formatS7Operand(n.operand, tags);
      if (n.type === 'NO') {
        lines.push(`      ${opPrefix.padEnd(5, ' ')} ${sym};`);
      } else if (n.type === 'NC') {
        lines.push(`      ${(opPrefix + 'N').padEnd(5, ' ')} ${sym};`);
      } else {
        // Fallback for P/N edge if ever used
        lines.push(`      ${opPrefix.padEnd(5, ' ')} ${sym};`);
      }
    } else if (n.kind === 'branch') {
      const branches = n.branches.filter((b) => b.length > 0);
      if (branches.length === 0) continue;
      if (branches.length === 1) {
        emitConditionAwl(branches[0], tags, lines, { useOrOp: i === 0 && useOrOp });
        continue;
      }

      // Check if all branches are single contacts -> simple O / ON list inside A( ... )
      const allSingleContacts = branches.every(
        (b) => b.length === 1 && b[0].kind === 'contact' && (b[0].type === 'NO' || b[0].type === 'NC')
      );

      lines.push(`      ${opPrefix}(    ;`);
      if (allSingleContacts) {
        for (const b of branches) {
          const c = b[0];
          const sym = formatS7Operand(c.operand, tags);
          const mnem = c.type === 'NC' ? 'ON' : 'O';
          lines.push(`      ${mnem.padEnd(5, ' ')} ${sym};`);
        }
      } else {
        branches.forEach((b, bIdx) => {
          const isSingleContact =
            b.length === 1 && b[0].kind === 'contact' && (b[0].type === 'NO' || b[0].type === 'NC');
          if (bIdx === 0) {
            emitConditionAwl(b, tags, lines, { useOrOp: false });
          } else if (isSingleContact) {
            const c = b[0];
            const sym = formatS7Operand(c.operand, tags);
            const mnem = c.type === 'NC' ? 'ON' : 'O';
            lines.push(`      ${mnem.padEnd(5, ' ')} ${sym};`);
          } else {
            lines.push(`      O     ;`);
            emitConditionAwl(b, tags, lines, { useOrOp: false });
          }
        });
      }
      lines.push(`      )     ;`);
    }
  }
}

function emitNetworkAwl(net, tags) {
  const lines = [];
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

  // Split condition nodes vs output/timer nodes
  const condNodes = [];
  const actNodes = [];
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
    // Coil directly on power rail (e.g. OB100 startup coil)
    lines.push('      SET   ;');
  }

  for (const act of actNodes) {
    if (act.kind === 'coil') {
      const sym = formatS7Operand(act.operand, tags);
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
      const callParams = [`       IN := L 20.0`, `       PT := ${pt}`];
      if (act.etOperand?.trim()) {
        callParams.push(`       ET := ${formatS7Operand(act.etOperand, tags)}`);
      }
      // Canonical S7-300 LAD-convertible timer call using L 20.0 + BLD 103
      lines.push('      =     L 20.0;');
      lines.push('      BLD   103;');
      lines.push(`      CALL  ${fnName} , ${db} (`);
      lines.push(callParams.join(',\r\n') + ');');
      lines.push('      NOP   0;');
    }
  }

  return lines.join('\r\n');
}

function generateAwl(project) {
  const parts = [];
  parts.push(`// =========================================================================`);
  parts.push(`// TIA Portal V14 (S7-300 / CPU 314C-2 PN/DP) 外部源文件 (.awl)`);
  parts.push(`// 项目名称: ${project.name}`);
  parts.push(`// 使用步骤:`);
  parts.push(`//   1. 先导入 "${project.name}_变量表.xlsx" (或 .sdf) 到「默认变量表」`);
  parts.push(`//   2. 在左侧项目树展开「外部源文件」->「添加新外部文件」选择本 .awl 文件`);
  parts.push(`//   3. 右键本 .awl 文件 ->「从源生成块」`);
  parts.push(`//   4. 右键生成的 OB1 / OB100 ->「切换编程语言」->「LAD」，即可转为梯形图！`);
  parts.push(`// =========================================================================`);
  parts.push('');

  // 1. Instance DBs for Timers / Counters
  const dbs = collectTimerCounterDbs(project.blocks || []);
  for (const inst of dbs) {
    parts.push(`DATA_BLOCK "${inst.dbName}"`);
    parts.push(`TITLE = ${inst.type} Instance DB`);
    parts.push(`VERSION : 0.1`);
    parts.push(`${inst.type}`);
    parts.push(`BEGIN`);
    parts.push(`END_DATA_BLOCK`);
    parts.push('');
  }

  // 2. OB100 (only if it has non-empty networks)
  const ob100 = (project.blocks || []).find((b) => b.type === 'OB100');
  if (ob100 && (ob100.networks || []).some((n) => (n.nodes || []).length > 0)) {
    const nets = normalizeNetworksForLad(ob100.networks);
    parts.push(`ORGANIZATION_BLOCK OB 100`);
    parts.push(`TITLE = "Complete Restart - ${project.name}"`);
    parts.push(`VERSION : 0.1`);
    parts.push(`VAR_TEMP`);
    parts.push(`  OB100_EV_CLASS : BYTE ;`);
    parts.push(`  OB100_STRTUP : BYTE ;`);
    parts.push(`  OB100_PRIORITY : BYTE ;`);
    parts.push(`  OB100_OB_NUMBR : BYTE ;`);
    parts.push(`  OB100_RESERVED_1 : BYTE ;`);
    parts.push(`  OB100_RESERVED_2 : BYTE ;`);
    parts.push(`  OB100_STOP : WORD ;`);
    parts.push(`  OB100_STRT_INFO : DWORD ;`);
    parts.push(`  OB100_DATE_TIME : DATE_AND_TIME ;`);
    parts.push(`END_VAR`);
    parts.push(`BEGIN`);
    for (const net of nets) {
      parts.push(emitNetworkAwl(net, project.tags || []));
    }
    parts.push(`END_ORGANIZATION_BLOCK`);
    parts.push('');
  }

  // 3. OB1
  const ob1 = (project.blocks || []).find((b) => b.type === 'OB1');
  if (ob1) {
    const nets = normalizeNetworksForLad(ob1.networks || []);
    parts.push(`ORGANIZATION_BLOCK OB 1`);
    parts.push(`TITLE = "Main Program Sweep (Cycle) - ${project.name}"`);
    parts.push(`VERSION : 0.1`);
    parts.push(`VAR_TEMP`);
    parts.push(`  OB1_EV_CLASS : BYTE ;`);
    parts.push(`  OB1_SCAN_1 : BYTE ;`);
    parts.push(`  OB1_PRIORITY : BYTE ;`);
    parts.push(`  OB1_OB_NUMBR : BYTE ;`);
    parts.push(`  OB1_RESERVED_1 : BYTE ;`);
    parts.push(`  OB1_RESERVED_2 : BYTE ;`);
    parts.push(`  OB1_PREV_CYCLE : INT ;`);
    parts.push(`  OB1_MIN_CYCLE : INT ;`);
    parts.push(`  OB1_MAX_CYCLE : INT ;`);
    parts.push(`  OB1_DATE_TIME : DATE_AND_TIME ;`);
    parts.push(`END_VAR`);
    parts.push(`BEGIN`);
    for (const net of nets) {
      parts.push(emitNetworkAwl(net, project.tags || []));
    }
    parts.push(`END_ORGANIZATION_BLOCK`);
    parts.push('');
  }

  return parts.join('\r\n');
}

// ============================================================================
// 2. Backup SCL Generator
// ============================================================================

function emitSeriesScl(nodes, inExpr, tags, lines, indent = '    ') {
  let expr = inExpr;
  for (const node of nodes) {
    if (node.kind === 'contact') {
      const op = formatS7Operand(node.operand, tags);
      if (node.type === 'NO') expr = expr === 'TRUE' ? op : `(${expr}) AND ${op}`;
      else if (node.type === 'NC') expr = expr === 'TRUE' ? `NOT ${op}` : `(${expr}) AND NOT ${op}`;
    } else if (node.kind === 'branch') {
      const subExprs = node.branches.map((sub) => `(${emitSeriesScl(sub, 'TRUE', tags, lines, indent)})`);
      const combined = subExprs.length > 1 ? `(${subExprs.join(' OR ')})` : subExprs[0] || 'TRUE';
      expr = expr === 'TRUE' ? combined : `(${expr}) AND ${combined}`;
    } else if (node.kind === 'coil') {
      const op = formatS7Operand(node.operand, tags);
      if (node.type === 'OUT') lines.push(`${indent}${op} := ${expr};`);
      else if (node.type === 'OUT_NOT') lines.push(`${indent}${op} := NOT (${expr});`);
      else if (node.type === 'SET') lines.push(`${indent}IF ${expr} THEN ${op} := TRUE; END_IF;`);
      else if (node.type === 'RESET') lines.push(`${indent}IF ${expr} THEN ${op} := FALSE; END_IF;`);
    } else if (node.kind === 'timer') {
      const db = `"${(node.dbName || 'T1').trim()}"`;
      const pt = (node.pt || 'T#1S').trim().toUpperCase();
      lines.push(`${indent}${db}(IN := ${expr}, PT := ${pt});`);
      expr = `${db}.Q`;
    }
  }
  return expr;
}

function generateScl(project) {
  const parts = [];
  parts.push(`// 备用 SCL 外部源文件（推荐优先使用 .awl 以支持切换为 LAD 梯形图）`);
  const dbs = collectTimerCounterDbs(project.blocks || []);
  for (const inst of dbs) {
    parts.push(`DATA_BLOCK "${inst.dbName}"\r\nVERSION : 0.1\r\n${inst.type}\r\nBEGIN\r\nEND_DATA_BLOCK\r\n`);
  }
  for (const block of project.blocks || []) {
    if (block.type === 'OB100' && !(block.networks || []).some((n) => (n.nodes || []).length > 0)) {
      continue;
    }
    const lines = [];
    (block.networks || []).forEach((net, i) => {
      lines.push(`    // 程序段 ${i + 1}: ${net.title || ''}`);
      if (net.nodes?.length) emitSeriesScl(net.nodes, 'TRUE', project.tags || [], lines);
      lines.push('');
    });
    const obNum = block.type === 'OB100' ? 'OB 100' : 'OB 1';
    parts.push(`ORGANIZATION_BLOCK ${obNum}\r\nTITLE = ${block.type} - ${project.name}\r\nVERSION : 0.1\r\nBEGIN\r\n${lines.join('\r\n')}END_ORGANIZATION_BLOCK\r\n`);
  }
  return parts.join('\r\n');
}

// ============================================================================
// 3. TIA Portal V14 Tag Table Exporters (.xlsx with TIA_Version=1.0 & .sdf)
// ============================================================================

function writeTiaXlsx(tags, outPath) {
  const rows = tags.map((t) => ({
    Name: t.name,
    Path: 'Default tag table',
    'Data Type': t.dataType || 'Bool',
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
    { wch: 24 },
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
  XLSX.writeFile(wb, outPath);
}

function writeTiaSdf(tags, outPath) {
  const esc = (s) => `"${String(s || '').replace(/"/g, '""')}"`;
  const lines = tags.map((t) =>
    [
      esc(t.name),
      esc(normalizeAddress(t.address).replace(/^%/, '')),
      esc((t.dataType || 'Bool').toUpperCase()),
      esc(t.comment || ''),
    ].join(',')
  );
  // UTF-8 with BOM so Chinese tag names open cleanly on Windows / TIA Portal
  fs.writeFileSync(outPath, '\uFEFF' + lines.join('\r\n') + '\r\n', 'utf8');
}

// ============================================================================
// 4. Standalone Visual LAD + Tag Table HTML Generator (Zero Dependencies)
// ============================================================================

function escHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function measureNode(node) {
  if (node.kind === 'contact' || node.kind === 'coil') return { w: 108, h: 66 };
  if (node.kind === 'timer') return { w: 148, h: 96 };
  if (node.kind === 'branch') {
    const subMetrics = node.branches.map((b) => measureSeries(b));
    const maxW = Math.max(...subMetrics.map((m) => m.w), 80);
    const totalH = subMetrics.reduce((acc, m) => acc + m.h, 0) + Math.max(0, subMetrics.length - 1) * 14;
    return { w: maxW + 36, h: totalH };
  }
  return { w: 96, h: 66 };
}

function measureSeries(nodes) {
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

function renderNodeSvg(node, x, y, boxW, wireY, tags) {
  const parts = [];
  const addrOf = (op) => {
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
    const innerW = boxW - 36;
    const leftX = x + 18;
    const rightX = x + boxW - 18;
    parts.push(`<line x1="${x}" y1="${wireY}" x2="${leftX}" y2="${wireY}" stroke="#1e293b" stroke-width="2"/>`);
    parts.push(`<line x1="${rightX}" y1="${wireY}" x2="${x + boxW}" y2="${wireY}" stroke="#1e293b" stroke-width="2"/>`);

    let curY = y;
    const branchWireYs = [];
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

function renderNetworkSvg(net, tags) {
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

  const parts = [];
  // Left power rail
  parts.push(`<line x1="${padX}" y1="${padTop}" x2="${padX}" y2="${svgH - 10}" stroke="#0f172a" stroke-width="3.5"/>`);

  let curX = padX;
  for (const n of nodes) {
    const nm = measureNode(n);
    parts.push(renderNodeSvg(n, curX, padTop, nm.w, wireY, tags));
    curX += nm.w;
  }

  // Right line to rail if coil/timer ends early
  if (curX < svgW - padX) {
    parts.push(`<line x1="${curX}" y1="${wireY}" x2="${svgW - padX}" y2="${wireY}" stroke="#cbd5e1" stroke-width="1.5" stroke-dasharray="4 4"/>`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}">${parts.join('\n')}</svg>`;
}

function generateHtml(project) {
  const tagRows = (project.tags || [])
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

  const blockSections = (project.blocks || [])
    .map((b) => {
      const normNets = normalizeNetworksForLad(b.networks || []);
      const netCards = normNets
        .map(
          (net, idx) => `<div class="net-card">
            <div class="net-head">程序段 ${idx + 1}：${escHtml(net.title || '')}${net.comment ? ` <span class="net-cmt">— ${escHtml(net.comment)}</span>` : ''}</div>
            <div class="net-body">${renderNetworkSvg(net, project.tags || [])}</div>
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
<title>${escHtml(project.name)} — LAD 梯形图与符号表</title>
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
  <h1>${escHtml(project.name)} — TIA Portal V14 (S7-300) LAD 梯形图与符号表</h1>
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
// Main CLI
// ============================================================================

function convertOne(jsonPath, outRoot) {
  const raw = fs.readFileSync(jsonPath, 'utf8');
  const project = JSON.parse(raw);
  const name = (project.name || path.basename(jsonPath, '.json')).trim();
  const outDir = path.join(outRoot, name);
  fs.mkdirSync(outDir, { recursive: true });

  const xlsxPath = path.join(outDir, `${name}_变量表.xlsx`);
  const sdfPath = path.join(outDir, `${name}_变量表.sdf`);
  const awlPath = path.join(outDir, `${name}_LAD可切换.awl`);
  const sclPath = path.join(outDir, `${name}_备用.scl`);
  const htmlPath = path.join(outDir, `${name}_梯形图与符号表.html`);

  writeTiaXlsx(project.tags || [], xlsxPath);
  writeTiaSdf(project.tags || [], sdfPath);
  // Write AWL & SCL with UTF-8 BOM (TIA Portal V14 handles UTF-8 BOM with Chinese comments/tag names cleanly)
  fs.writeFileSync(awlPath, '\uFEFF' + generateAwl(project), 'utf8');
  fs.writeFileSync(sclPath, '\uFEFF' + generateScl(project), 'utf8');
  fs.writeFileSync(htmlPath, generateHtml(project), 'utf8');

  console.log(`[OK] ${name} -> ${outDir}`);
}

const args = process.argv.slice(2);
const projDir = path.resolve(args[0] || path.join(import.meta.dirname, '..', 'proj'));
const outRoot = path.resolve(args[1] || path.join(import.meta.dirname, '..', '..', 'tia_export'));

const stat = fs.statSync(projDir);
if (stat.isDirectory()) {
  const files = fs.readdirSync(projDir).filter((f) => f.toLowerCase().endsWith('.json'));
  for (const f of files) {
    convertOne(path.join(projDir, f), outRoot);
  }
} else {
  convertOne(projDir, outRoot);
}
