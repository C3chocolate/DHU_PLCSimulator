import { getOperandDisplay } from './address';
import { collectDbInstances, DbInstanceInfo } from './treeOps';
import {
  BranchNode,
  CallNode,
  CoilNode,
  CompareNode,
  ContactNode,
  CounterNode,
  LadNetwork,
  LadNode,
  MoveNode,
  PlcProject,
  PlcTag,
  ProgramBlock,
  TimerNode,
} from './types';

// ============================================================================
// TIA Portal V14 Authentic 1:1 SVG Ladder Renderer & Standalone HTML Exporter
// ============================================================================

const RAIL_X = 24;
const ROW_GAP = 14;
const COIL_TAIL_W = 28;
const RIGHT_PAD = 18;
const FONT_FAMILY = "'Segoe UI', 'Microsoft YaHei', 'SimSun', Arial, sans-serif";

interface NodeBox {
  width: number;
  topH: number;    // pixels above wire centerline
  bottomH: number; // pixels below wire centerline
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Estimate visual width in half-width chars (CJK = 2, ASCII = 1) */
function visualLen(s: string): number {
  let n = 0;
  for (const ch of s) {
    n += ch.charCodeAt(0) > 255 ? 2 : 1;
  }
  return n;
}

/** Wrap symbol text cleanly like TIA Portal V14 (prefer _/space break, never orphan closing quote) */
function wrapLabel(text: string, maxUnits = 15): string[] {
  if (!text) return [];
  if (visualLen(text) <= maxUnits + 2) return [text];
  const lines: string[] = [];
  let cur = '';
  let curLen = 0;
  for (const ch of text) {
    const w = ch.charCodeAt(0) > 255 ? 2 : 1;
    if (curLen + w > maxUnits && cur.length > 0 && ch !== '"') {
      lines.push(cur);
      cur = ch;
      curLen = w;
    } else {
      cur += ch;
      curLen += w;
    }
  }
  if (cur) {
    if (cur === '"' && lines.length > 0) {
      lines[lines.length - 1] += '"';
    } else {
      lines.push(cur);
    }
  }
  return lines.slice(0, 3);
}

/** Resolve authentic TIA Portal V14 teal address + quoted black symbol */
function resolveTiaLabel(
  rawOperand: string,
  tags: PlcTag[],
  dbInstances: DbInstanceInfo[]
): { address: string; symbol: string; isLiteral: boolean } {
  const trimmed = rawOperand.trim();
  if (!trimmed) return { address: '<??>', symbol: '', isLiteral: false };

  // Integer / Time literal
  if (/^-?\d+$/.test(trimmed) || /^T#/i.test(trimmed)) {
    return { address: '', symbol: trimmed, isLiteral: true };
  }

  // Timer / Counter member e.g. T3.Q, "T3".Q, C5.CV
  const mem = trimmed.match(/^"?([^".]+)"?\.(Q|ET|CV)$/i);
  if (mem) {
    const dbName = mem[1].trim();
    const field = mem[2].toUpperCase();
    const inst = dbInstances.find(
      (d) => d.dbName.toLowerCase() === dbName.toLowerCase()
    );
    const dbNum = inst ? inst.dbNumber : 1;
    let addr = `%DB${dbNum}`;
    if (field === 'Q') {
      addr = inst?.category === 'counter' ? `%DB${dbNum}.DBX4.0` : `%DB${dbNum}.DBX6.0`;
    } else if (field === 'ET') {
      addr = `%DB${dbNum}.DBD8`;
    } else if (field === 'CV') {
      addr = `%DB${dbNum}.DBW6`;
    }
    return { address: addr, symbol: `"${dbName}".${field}`, isLiteral: false };
  }

  const disp = getOperandDisplay(trimmed, tags);
  return { address: disp.address, symbol: disp.symbol, isLiteral: false };
}

function getDbHeader(
  dbName: string,
  dbInstances: DbInstanceInfo[]
): { address: string; symbol: string } {
  const clean = dbName.trim() || 'DB1';
  const inst = dbInstances.find(
    (d) => d.dbName.toLowerCase() === clean.toLowerCase()
  );
  return {
    address: inst ? `%DB${inst.dbNumber}` : '%DB1',
    symbol: `"${clean}"`,
  };
}

// ---------- Pass 1: Measure exact node boxes relative to wire y=0 ----------

interface LayoutCtx {
  tags: PlcTag[];
  dbInstances: DbInstanceInfo[];
  blocks: ProgramBlock[];
}

function measureContactOrCoil(
  operand: string,
  ctx: LayoutCtx,
  minW = 104
): NodeBox {
  const { address, symbol } = resolveTiaLabel(operand, ctx.tags, ctx.dbInstances);
  const symLines = wrapLabel(symbol, 15);
  const maxUnits = Math.max(
    visualLen(address),
    ...symLines.map((l) => visualLen(l)),
    8
  );
  const width = Math.max(minW, Math.ceil(maxUnits * 7.2) + 24);
  const labelLines = (address ? 1 : 0) + symLines.length;
  // 10px bar half-height + 8px gap + 15px per label line + 10px top margin
  const topH = 18 + labelLines * 15 + 10;
  const bottomH = 16;
  return { width, topH, bottomH };
}

function measureTimer(node: TimerNode, ctx: LayoutCtx): NodeBox {
  const hdr = getDbHeader(node.dbName, ctx.dbInstances);
  const symLines = wrapLabel(hdr.symbol, 16);
  const ptW = Math.max(46, visualLen(node.pt || 'T#0s') * 7 + 12);
  const etLabel = node.etOperand?.trim() ? node.etOperand.trim() : '...';
  const etW = Math.max(36, visualLen(etLabel) * 7 + 12);
  const boxW = 92;
  const leftPad = Math.max(24, ptW + 14);
  const rightPad = Math.max(24, etW + 14);
  const width = leftPad + boxW + rightPad;
  // Above IN/Q wire: 46px box top + 7px gap + label lines + 8px margin
  const topH = 54 + (1 + symLines.length) * 15 + 8;
  // Below IN/Q wire: 36px box bottom + 12px padding
  const bottomH = 48;
  return { width, topH, bottomH };
}

function measureCounter(node: CounterNode, ctx: LayoutCtx): NodeBox {
  const hdr = getDbHeader(node.dbName, ctx.dbInstances);
  const symLines = wrapLabel(hdr.symbol, 16);
  const rLabel = node.resetOperand?.trim()
    ? resolveTiaLabel(node.resetOperand, ctx.tags, ctx.dbInstances).symbol ||
      node.resetOperand.trim()
    : '';
  const pvText = String(node.pv);
  const leftTextW = Math.max(
    46,
    visualLen(rLabel) * 7 + 14,
    visualLen(pvText) * 7 + 14
  );
  const cvLabel = node.cvOperand?.trim() ? node.cvOperand.trim() : '...';
  const rightTextW = Math.max(36, visualLen(cvLabel) * 7 + 14);
  const boxW = 92;
  const width = leftTextW + 16 + boxW + rightTextW + 16;
  const topH = 54 + (1 + symLines.length) * 15 + 8;
  // CTU box is taller below CU/Q (CV, R, PV)
  const bottomH = 102;
  return { width, topH, bottomH };
}

function measureCompare(node: CompareNode, ctx: LayoutCtx): NodeBox {
  const topDisp = resolveTiaLabel(node.in1, ctx.tags, ctx.dbInstances);
  const botDisp = resolveTiaLabel(node.in2, ctx.tags, ctx.dbInstances);
  const topText = topDisp.symbol || topDisp.address;
  const botText = botDisp.symbol || botDisp.address;
  const topLines = wrapLabel(topText, 15);
  const botLines = wrapLabel(botText, 15);
  const maxU = Math.max(
    ...topLines.map((l) => visualLen(l)),
    ...botLines.map((l) => visualLen(l)),
    8
  );
  const width = Math.max(106, Math.ceil(maxU * 7.2) + 24);
  const topH = 22 + (topDisp.address && !topDisp.isLiteral ? 15 : 0) + topLines.length * 15 + 6;
  const bottomH = 22 + botLines.length * 15 + 6;
  return { width, topH, bottomH };
}

function measureMove(node: MoveNode, ctx: LayoutCtx): NodeBox {
  const inDisp = resolveTiaLabel(node.inVal, ctx.tags, ctx.dbInstances);
  const outDisp = resolveTiaLabel(node.outVal, ctx.tags, ctx.dbInstances);
  const inText = inDisp.symbol || inDisp.address;
  const outText = outDisp.symbol || outDisp.address;
  const leftW = Math.max(42, visualLen(inText) * 7 + 16);
  const rightW = Math.max(66, visualLen(outText) * 7 + 16);
  const boxW = 92;
  return {
    width: leftW + boxW + rightW + 20,
    topH: 38,
    bottomH: 52,
  };
}

function measureCall(node: CallNode, ctx: LayoutCtx): NodeBox {
  const target = ctx.blocks.find((b) => b.id === node.blockId);
  const title = target ? `${target.name} [FC${target.number}]` : 'FC?';
  const boxW = Math.max(100, visualLen(title) * 7.4 + 24);
  return {
    width: boxW + 44,
    topH: 40,
    bottomH: 36,
  };
}

function measureNode(node: LadNode, ctx: LayoutCtx, atLeftRail = false): NodeBox {
  switch (node.kind) {
    case 'contact':
      return measureContactOrCoil(node.operand, ctx, 108);
    case 'coil':
      return measureContactOrCoil(node.operand, ctx, 104);
    case 'timer':
      return measureTimer(node, ctx);
    case 'counter':
      return measureCounter(node, ctx);
    case 'compare':
      return measureCompare(node, ctx);
    case 'move':
      return measureMove(node, ctx);
    case 'call':
      return measureCall(node, ctx);
    case 'branch':
      return measureBranch(node, ctx, atLeftRail);
  }
}

function measureSeries(
  nodes: LadNode[],
  ctx: LayoutCtx,
  atLeftRail = false
): NodeBox {
  if (nodes.length === 0) return { width: 40, topH: 24, bottomH: 16 };
  let totalW = 0;
  let maxTop = 24;
  let maxBot = 16;
  nodes.forEach((n, idx) => {
    const b = measureNode(n, ctx, atLeftRail && idx === 0);
    totalW += b.width;
    if (b.topH > maxTop) maxTop = b.topH;
    if (b.bottomH > maxBot) maxBot = b.bottomH;
  });
  return { width: totalW, topH: maxTop, bottomH: maxBot };
}

function measureBranch(
  node: BranchNode,
  ctx: LayoutCtx,
  atLeftRail = false
): NodeBox {
  if (node.branches.length === 0) return { width: 40, topH: 24, bottomH: 16 };
  const rowBoxes = node.branches.map((sub) => measureSeries(sub, ctx, atLeftRail));
  const maxRowW = Math.max(...rowBoxes.map((b) => b.width), 80);

  // Left vertical split stub is 0 when directly attached to the main left power rail
  const leftStub = atLeftRail ? 0 : 18;
  const rightStub = 18;
  const innerPadLeft = atLeftRail ? 0 : 10;
  const innerPadRight = 14;

  // Top row's wire sits at y = 0 (same baseline as incoming wire!)
  const topH = rowBoxes[0].topH;
  let bottomH = rowBoxes[0].bottomH;
  for (let i = 1; i < rowBoxes.length; i++) {
    bottomH += ROW_GAP + rowBoxes[i].topH + rowBoxes[i].bottomH;
  }

  return {
    width: leftStub + innerPadLeft + maxRowW + innerPadRight + rightStub,
    topH,
    bottomH,
  };
}

// ---------- Pass 2: Render crisp TIA Portal V14 SVG primitives ----------

function renderLabelAbove(
  cx: number,
  wireY: number,
  barHalfH: number,
  address: string,
  symbol: string
): string {
  const symLines = wrapLabel(symbol, 15);
  const out: string[] = [];
  // Bottom-most line sits 7px above bar top
  let y = wireY - barHalfH - 7;
  for (let i = symLines.length - 1; i >= 0; i--) {
    out.push(
      `<text x="${cx}" y="${y}" text-anchor="middle" font-size="12" fill="#000000" font-family="${FONT_FAMILY}">${escapeXml(
        symLines[i]
      )}</text>`
    );
    y -= 15;
  }
  if (address) {
    out.push(
      `<text x="${cx}" y="${y}" text-anchor="middle" font-size="12" font-weight="700" fill="#008080" font-family="${FONT_FAMILY}">${escapeXml(
        address
      )}</text>`
    );
  }
  return out.join('');
}

function renderContact(
  node: ContactNode,
  x: number,
  y: number,
  box: NodeBox,
  ctx: LayoutCtx
): string {
  const cx = x + box.width / 2;
  const halfGap = node.type === 'P' || node.type === 'N' ? 10 : 8;
  const barH = 10;
  const { address, symbol } = resolveTiaLabel(node.operand, ctx.tags, ctx.dbInstances);

  let glyph = '';
  // Incoming and outgoing horizontal wires
  glyph += `<line x1="${x}" y1="${y}" x2="${cx - halfGap}" y2="${y}" stroke="#000000" stroke-width="2"/>`;
  glyph += `<line x1="${cx + halfGap}" y1="${y}" x2="${x + box.width}" y2="${y}" stroke="#000000" stroke-width="2"/>`;
  // Vertical contact bars
  glyph += `<line x1="${cx - halfGap}" y1="${y - barH}" x2="${cx - halfGap}" y2="${y + barH}" stroke="#000000" stroke-width="2"/>`;
  glyph += `<line x1="${cx + halfGap}" y1="${y - barH}" x2="${cx + halfGap}" y2="${y + barH}" stroke="#000000" stroke-width="2"/>`;

  if (node.type === 'NC') {
    glyph += `<line x1="${cx - 6}" y1="${y + 9}" x2="${cx + 6}" y2="${y - 9}" stroke="#000000" stroke-width="2"/>`;
  } else if (node.type === 'P' || node.type === 'N') {
    glyph += `<text x="${cx}" y="${y + 4.5}" text-anchor="middle" font-size="12" font-weight="700" fill="#000000" font-family="${FONT_FAMILY}">${node.type}</text>`;
  }

  glyph += renderLabelAbove(cx, y, barH, address, symbol);
  return glyph;
}

function renderCoil(
  node: CoilNode,
  x: number,
  y: number,
  box: NodeBox,
  ctx: LayoutCtx
): string {
  const cx = x + box.width / 2;
  const halfGap = 11;
  const arcH = 10;
  const { address, symbol } = resolveTiaLabel(node.operand, ctx.tags, ctx.dbInstances);

  let glyph = '';
  glyph += `<line x1="${x}" y1="${y}" x2="${cx - halfGap}" y2="${y}" stroke="#000000" stroke-width="2"/>`;
  glyph += `<line x1="${cx + halfGap}" y1="${y}" x2="${x + box.width}" y2="${y}" stroke="#000000" stroke-width="2"/>`;

  // Smooth TIA Portal V14 coil parentheses arcs
  glyph += `<path d="M ${cx - 8} ${y - arcH} Q ${cx - 14} ${y} ${cx - 8} ${y + arcH}" stroke="#000000" stroke-width="2" fill="none"/>`;
  glyph += `<path d="M ${cx + 8} ${y - arcH} Q ${cx + 14} ${y} ${cx + 8} ${y + arcH}" stroke="#000000" stroke-width="2" fill="none"/>`;

  if (node.type === 'SET') {
    glyph += `<text x="${cx}" y="${y + 4.5}" text-anchor="middle" font-size="12" font-weight="700" fill="#000000" font-family="${FONT_FAMILY}">S</text>`;
  } else if (node.type === 'RESET') {
    glyph += `<text x="${cx}" y="${y + 4.5}" text-anchor="middle" font-size="12" font-weight="700" fill="#000000" font-family="${FONT_FAMILY}">R</text>`;
  } else if (node.type === 'OUT_NOT') {
    glyph += `<line x1="${cx - 5}" y1="${y + 8}" x2="${cx + 5}" y2="${y - 8}" stroke="#000000" stroke-width="2"/>`;
  }

  glyph += renderLabelAbove(cx, y, arcH, address, symbol);
  return glyph;
}

function renderTimer(
  node: TimerNode,
  x: number,
  y: number,
  box: NodeBox,
  ctx: LayoutCtx
): string {
  const hdr = getDbHeader(node.dbName, ctx.dbInstances);
  const ptText = node.pt || 'T#0s';
  const ptW = Math.max(46, visualLen(ptText) * 7 + 12);
  const leftPad = Math.max(24, ptW + 14);
  const boxW = 92;
  const bx = x + leftPad;
  const headerH = 38;
  const bodyH = 44;
  const by = y - headerH - 8; // IN/Q wire sits 8px into body (below header)
  const cx = bx + boxW / 2;

  const etRaw = node.etOperand?.trim();
  const etDisp = etRaw ? resolveTiaLabel(etRaw, ctx.tags, ctx.dbInstances) : null;
  const etText = etDisp ? etDisp.symbol || etDisp.address : '...';

  const parts: string[] = [];
  // Main IN / Q black wires
  parts.push(`<line x1="${x}" y1="${y}" x2="${bx}" y2="${y}" stroke="#000000" stroke-width="2"/>`);
  parts.push(`<line x1="${bx + boxW}" y1="${y}" x2="${x + box.width}" y2="${y}" stroke="#000000" stroke-width="2"/>`);

  // TIA Portal V14 flat box: #CCD3DF header + #E1E5EC body (no dark outer border!)
  parts.push(`<rect x="${bx}" y="${by}" width="${boxW}" height="${headerH}" fill="#CCD3DF"/>`);
  parts.push(`<rect x="${bx}" y="${by + headerH}" width="${boxW}" height="${bodyH}" fill="#E1E5EC"/>`);

  // Header title + Time badge
  parts.push(
    `<text x="${cx}" y="${by + 14}" text-anchor="middle" font-size="12" font-weight="700" fill="#000000" font-family="${FONT_FAMILY}">${node.type}</text>`
  );
  parts.push(`<rect x="${cx - 19}" y="${by + 19}" width="38" height="15" fill="#D6DCE6" stroke="#EFF2F6" stroke-width="1"/>`);
  parts.push(
    `<text x="${cx}" y="${by + 30.5}" text-anchor="middle" font-size="11" fill="#000000" font-family="${FONT_FAMILY}">Time</text>`
  );

  // Subtle white sheen bars under IN and Q (signature TIA V14 detail!)
  parts.push(`<rect x="${bx}" y="${y + 8}" width="24" height="3" fill="#F4F6F9"/>`);
  parts.push(`<rect x="${bx + boxW - 24}" y="${y + 8}" width="24" height="3" fill="#F4F6F9"/>`);

  // Pin labels inside box
  parts.push(`<text x="${bx + 6}" y="${y + 4}" font-size="11.5" fill="#000000" font-family="${FONT_FAMILY}">IN</text>`);
  parts.push(`<text x="${bx + boxW - 6}" y="${y + 4}" text-anchor="end" font-size="11.5" fill="#000000" font-family="${FONT_FAMILY}">Q</text>`);

  const ptY = y + 23;
  parts.push(`<text x="${bx + 6}" y="${ptY + 4}" font-size="11.5" fill="#000000" font-family="${FONT_FAMILY}">PT</text>`);
  parts.push(`<text x="${bx + boxW - 6}" y="${ptY + 4}" text-anchor="end" font-size="11.5" fill="#000000" font-family="${FONT_FAMILY}">ET</text>`);

  // Orange parameter stubs for PT & ET
  parts.push(`<line x1="${bx - 12}" y1="${ptY}" x2="${bx}" y2="${ptY}" stroke="#E08A1E" stroke-width="2"/>`);
  parts.push(`<line x1="${bx + boxW}" y1="${ptY}" x2="${bx + boxW + 12}" y2="${ptY}" stroke="#E08A1E" stroke-width="2"/>`);

  // PT blue literal / ET value
  const isPtLit = /^T#/i.test(ptText) || /^\d+$/.test(ptText);
  parts.push(
    `<text x="${bx - 16}" y="${ptY + 4}" text-anchor="end" font-size="11.5" fill="${
      isPtLit ? '#3B6EB5' : '#000000'
    }" font-family="${FONT_FAMILY}">${escapeXml(ptText)}</text>`
  );
  parts.push(
    `<text x="${bx + boxW + 16}" y="${ptY + 4}" text-anchor="start" font-size="11.5" font-weight="${
      etRaw ? '400' : '700'
    }" fill="${etRaw ? '#000000' : '#000000'}" font-family="${FONT_FAMILY}">${escapeXml(
      etText
    )}</text>`
  );

  // %DB label above box
  parts.push(renderLabelAbove(cx, by + 10, 10, hdr.address, hdr.symbol));
  return parts.join('');
}

function renderCounter(
  node: CounterNode,
  x: number,
  y: number,
  box: NodeBox,
  ctx: LayoutCtx
): string {
  const hdr = getDbHeader(node.dbName, ctx.dbInstances);
  const rDisp = node.resetOperand?.trim()
    ? resolveTiaLabel(node.resetOperand, ctx.tags, ctx.dbInstances)
    : null;
  const rLabel = rDisp ? rDisp.symbol || rDisp.address : '';
  const pvText = String(node.pv);
  const leftTextW = Math.max(
    46,
    visualLen(rLabel) * 7 + 14,
    visualLen(pvText) * 7 + 14
  );
  const boxW = 92;
  const bx = x + leftTextW + 16;
  const headerH = 38;
  const bodyH = 98;
  const by = y - headerH - 8;
  const cx = bx + boxW / 2;

  const pinIn = node.type === 'CTU' ? 'CU' : 'CD';
  const pinRst = node.type === 'CTU' ? 'R' : 'LD';

  const cvRaw = node.cvOperand?.trim();
  const cvDisp = cvRaw ? resolveTiaLabel(cvRaw, ctx.tags, ctx.dbInstances) : null;
  const cvText = cvDisp ? cvDisp.symbol || cvDisp.address : '...';

  const parts: string[] = [];
  // Main CU/Q black wires
  parts.push(`<line x1="${x}" y1="${y}" x2="${bx}" y2="${y}" stroke="#000000" stroke-width="2"/>`);
  parts.push(`<line x1="${bx + boxW}" y1="${y}" x2="${x + box.width}" y2="${y}" stroke="#000000" stroke-width="2"/>`);

  // Flat TIA V14 box
  parts.push(`<rect x="${bx}" y="${by}" width="${boxW}" height="${headerH}" fill="#CCD3DF"/>`);
  parts.push(`<rect x="${bx}" y="${by + headerH}" width="${boxW}" height="${bodyH}" fill="#E1E5EC"/>`);

  // Title + Int badge
  parts.push(
    `<text x="${cx}" y="${by + 14}" text-anchor="middle" font-size="12" font-weight="700" fill="#000000" font-family="${FONT_FAMILY}">${node.type}</text>`
  );
  parts.push(`<rect x="${cx - 16}" y="${by + 19}" width="32" height="15" fill="#D6DCE6" stroke="#EFF2F6" stroke-width="1"/>`);
  parts.push(
    `<text x="${cx}" y="${by + 30.5}" text-anchor="middle" font-size="11" fill="#000000" font-family="${FONT_FAMILY}">Int</text>`
  );

  // Subtle sheen below CU and R
  parts.push(`<rect x="${bx}" y="${y + 8}" width="24" height="3" fill="#F4F6F9"/>`);
  parts.push(`<rect x="${bx}" y="${y + 67}" width="24" height="3" fill="#F4F6F9"/>`);

  // CU / Q
  parts.push(`<text x="${bx + 6}" y="${y + 4}" font-size="11.5" fill="#000000" font-family="${FONT_FAMILY}">${pinIn}</text>`);
  parts.push(`<text x="${bx + boxW - 6}" y="${y + 4}" text-anchor="end" font-size="11.5" fill="#000000" font-family="${FONT_FAMILY}">Q</text>`);

  // CV (right)
  const cvY = y + 20;
  parts.push(`<text x="${bx + boxW - 6}" y="${cvY + 4}" text-anchor="end" font-size="11.5" fill="#000000" font-family="${FONT_FAMILY}">CV</text>`);
  parts.push(`<line x1="${bx + boxW}" y1="${cvY}" x2="${bx + boxW + 12}" y2="${cvY}" stroke="#E08A1E" stroke-width="2"/>`);
  parts.push(
    `<text x="${bx + boxW + 16}" y="${cvY + 4}" text-anchor="start" font-size="11.5" font-weight="${
      cvRaw ? '400' : '700'
    }" fill="#000000" font-family="${FONT_FAMILY}">${escapeXml(cvText)}</text>`
  );

  // R / LD (left)
  const rstY = y + 60;
  parts.push(`<text x="${bx + 6}" y="${rstY + 4}" font-size="11.5" fill="#000000" font-family="${FONT_FAMILY}">${pinRst}</text>`);
  parts.push(`<line x1="${bx - 14}" y1="${rstY}" x2="${bx}" y2="${rstY}" stroke="#000000" stroke-width="2"/>`);
  if (rLabel) {
    parts.push(
      `<text x="${bx - 18}" y="${rstY + 4}" text-anchor="end" font-size="11.5" fill="#000000" font-family="${FONT_FAMILY}">${escapeXml(
        rLabel
      )}</text>`
    );
  }

  // PV (left)
  const pvY = y + 79;
  parts.push(`<text x="${bx + 6}" y="${pvY + 4}" font-size="11.5" fill="#000000" font-family="${FONT_FAMILY}">PV</text>`);
  parts.push(`<line x1="${bx - 12}" y1="${pvY}" x2="${bx}" y2="${pvY}" stroke="#E08A1E" stroke-width="2"/>`);
  parts.push(
    `<text x="${bx - 16}" y="${pvY + 4}" text-anchor="end" font-size="11.5" fill="#3B6EB5" font-family="${FONT_FAMILY}">${escapeXml(
      pvText
    )}</text>`
  );

  // %DB header
  parts.push(renderLabelAbove(cx, by + 10, 10, hdr.address, hdr.symbol));
  return parts.join('');
}

function renderCompare(
  node: CompareNode,
  x: number,
  y: number,
  box: NodeBox,
  ctx: LayoutCtx
): string {
  const cx = x + box.width / 2;
  const halfGap = 15;
  const barH = 15;
  const topDisp = resolveTiaLabel(node.in1, ctx.tags, ctx.dbInstances);
  const botDisp = resolveTiaLabel(node.in2, ctx.tags, ctx.dbInstances);
  const opStr = node.op === '!=' ? '<>' : node.op;

  const parts: string[] = [];
  // Wires
  parts.push(`<line x1="${x}" y1="${y}" x2="${cx - halfGap}" y2="${y}" stroke="#000000" stroke-width="2"/>`);
  parts.push(`<line x1="${cx + halfGap}" y1="${y}" x2="${x + box.width}" y2="${y}" stroke="#000000" stroke-width="2"/>`);
  // Tall vertical bars (just like user's uploaded V14 screenshot!)
  parts.push(`<line x1="${cx - halfGap}" y1="${y - barH}" x2="${cx - halfGap}" y2="${y + barH}" stroke="#000000" stroke-width="2"/>`);
  parts.push(`<line x1="${cx + halfGap}" y1="${y - barH}" x2="${cx + halfGap}" y2="${y + barH}" stroke="#000000" stroke-width="2"/>`);

  // Operator & Int stacked between bars
  parts.push(
    `<text x="${cx}" y="${y - 2}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#000000" font-family="${FONT_FAMILY}">${escapeXml(
      opStr
    )}</text>`
  );
  parts.push(
    `<text x="${cx}" y="${y + 11}" text-anchor="middle" font-size="10.5" fill="#000000" font-family="${FONT_FAMILY}">Int</text>`
  );

  // Top operand (IN1)
  parts.push(
    renderLabelAbove(
      cx,
      y,
      barH,
      topDisp.isLiteral ? '' : topDisp.address,
      topDisp.symbol || topDisp.address
    )
  );

  // Bottom operand (IN2)
  const botLines = wrapLabel(botDisp.symbol || botDisp.address, 15);
  let by = y + barH + 14;
  for (const line of botLines) {
    parts.push(
      `<text x="${cx}" y="${by}" text-anchor="middle" font-size="11.5" fill="${
        botDisp.isLiteral ? '#3B6EB5' : '#000000'
      }" font-family="${FONT_FAMILY}">${escapeXml(line)}</text>`
    );
    by += 15;
  }

  return parts.join('');
}

function renderMove(
  node: MoveNode,
  x: number,
  y: number,
  box: NodeBox,
  ctx: LayoutCtx
): string {
  const inDisp = resolveTiaLabel(node.inVal, ctx.tags, ctx.dbInstances);
  const outDisp = resolveTiaLabel(node.outVal, ctx.tags, ctx.dbInstances);
  const inText = inDisp.symbol || inDisp.address;
  const outText = outDisp.symbol || outDisp.address;

  const leftW = Math.max(42, visualLen(inText) * 7 + 16);
  const boxW = 92;
  const bx = x + leftW + 10;
  const headerH = 22;
  const bodyH = 48;
  const by = y - headerH - 8;
  const cx = bx + boxW / 2;

  const parts: string[] = [];
  parts.push(`<line x1="${x}" y1="${y}" x2="${bx}" y2="${y}" stroke="#000000" stroke-width="2"/>`);
  parts.push(`<line x1="${bx + boxW}" y1="${y}" x2="${x + box.width}" y2="${y}" stroke="#000000" stroke-width="2"/>`);

  // Flat V14 MOVE box
  parts.push(`<rect x="${bx}" y="${by}" width="${boxW}" height="${headerH}" fill="#CCD3DF"/>`);
  parts.push(`<rect x="${bx}" y="${by + headerH}" width="${boxW}" height="${bodyH}" fill="#E1E5EC"/>`);
  parts.push(
    `<text x="${cx}" y="${by + 15}" text-anchor="middle" font-size="12" font-weight="700" fill="#000000" font-family="${FONT_FAMILY}">MOVE</text>`
  );

  // EN -- ENO line inside box
  parts.push(`<text x="${bx + 6}" y="${y + 4}" font-size="11.5" fill="#000000" font-family="${FONT_FAMILY}">EN</text>`);
  parts.push(`<line x1="${bx + 26}" y1="${y}" x2="${bx + boxW - 32}" y2="${y}" stroke="#B8C0CC" stroke-width="1.5"/>`);
  parts.push(`<text x="${bx + boxW - 6}" y="${y + 4}" text-anchor="end" font-size="11.5" fill="#7D8694" font-family="${FONT_FAMILY}">ENO</text>`);

  // IN (left) & OUT1 (right)
  const inY = y + 18;
  const outY = y + 32;
  parts.push(`<text x="${bx + 6}" y="${inY + 4}" font-size="11.5" fill="#000000" font-family="${FONT_FAMILY}">IN</text>`);
  parts.push(`<line x1="${bx - 12}" y1="${inY}" x2="${bx}" y2="${inY}" stroke="#E08A1E" stroke-width="2"/>`);
  parts.push(
    `<text x="${bx - 16}" y="${inY + 4}" text-anchor="end" font-size="11.5" fill="${
      inDisp.isLiteral ? '#3B6EB5' : '#000000'
    }" font-family="${FONT_FAMILY}">${escapeXml(inText)}</text>`
  );

  // Little yellow-green star next to OUT1 (TIA V14 detail!)
  parts.push(`<text x="${bx + boxW - 44}" y="${outY + 4}" font-size="12" font-weight="700" fill="#84A81C" font-family="${FONT_FAMILY}">*</text>`);
  parts.push(`<text x="${bx + boxW - 6}" y="${outY + 4}" text-anchor="end" font-size="11.5" fill="#000000" font-family="${FONT_FAMILY}">OUT1</text>`);
  parts.push(`<line x1="${bx + boxW}" y1="${outY}" x2="${bx + boxW + 12}" y2="${outY}" stroke="#E08A1E" stroke-width="2"/>`);
  parts.push(
    `<text x="${bx + boxW + 16}" y="${outY + 4}" text-anchor="start" font-size="11.5" fill="#000000" font-family="${FONT_FAMILY}">${escapeXml(
      outText
    )}</text>`
  );

  return parts.join('');
}

function renderCall(
  node: CallNode,
  x: number,
  y: number,
  box: NodeBox,
  ctx: LayoutCtx
): string {
  const target = ctx.blocks.find((b) => b.id === node.blockId);
  const title = target ? `${target.name} [FC${target.number}]` : 'FC?';
  const boxW = box.width - 44;
  const bx = x + 22;
  const headerH = 24;
  const bodyH = 34;
  const by = y - headerH - 8;
  const cx = bx + boxW / 2;

  const parts: string[] = [];
  parts.push(`<line x1="${x}" y1="${y}" x2="${bx}" y2="${y}" stroke="#000000" stroke-width="2"/>`);
  parts.push(`<line x1="${bx + boxW}" y1="${y}" x2="${x + box.width}" y2="${y}" stroke="#000000" stroke-width="2"/>`);
  parts.push(`<rect x="${bx}" y="${by}" width="${boxW}" height="${headerH}" fill="#CCD3DF"/>`);
  parts.push(`<rect x="${bx}" y="${by + headerH}" width="${boxW}" height="${bodyH}" fill="#E1E5EC"/>`);
  parts.push(
    `<text x="${cx}" y="${by + 16}" text-anchor="middle" font-size="12" font-weight="700" fill="#000000" font-family="${FONT_FAMILY}">${escapeXml(
      title
    )}</text>`
  );
  parts.push(`<text x="${bx + 6}" y="${y + 4}" font-size="11.5" fill="#000000" font-family="${FONT_FAMILY}">EN</text>`);
  parts.push(`<text x="${bx + boxW - 6}" y="${y + 4}" text-anchor="end" font-size="11.5" fill="#7D8694" font-family="${FONT_FAMILY}">ENO</text>`);
  return parts.join('');
}

function renderBranch(
  node: BranchNode,
  x: number,
  y: number,
  box: NodeBox,
  ctx: LayoutCtx,
  atLeftRail: boolean,
  isTerminalBranch = false
): string {
  if (node.branches.length === 0) return '';
  const rowBoxes = node.branches.map((sub) => measureSeries(sub, ctx, atLeftRail));
  const leftStub = atLeftRail ? 0 : 18;
  const rightStub = 18;
  const innerPadLeft = atLeftRail ? 0 : 10;

  const splitX = x + leftStub;
  const contentStartX = splitX + innerPadLeft;
  const mergeX = x + box.width - rightStub;

  const allBranchesEndWithCoil =
    isTerminalBranch &&
    node.branches.every((sub) => sub.length > 0 && sub[sub.length - 1].kind === 'coil');

  const parts: string[] = [];

  // Incoming & outgoing stubs
  if (leftStub > 0) {
    parts.push(`<line x1="${x}" y1="${y}" x2="${splitX}" y2="${y}" stroke="#000000" stroke-width="2"/>`);
  }
  if (!allBranchesEndWithCoil) {
    parts.push(`<line x1="${mergeX}" y1="${y}" x2="${x + box.width}" y2="${y}" stroke="#000000" stroke-width="2"/>`);
  }

  // Compute y centerline for each parallel branch
  const rowYs: number[] = [];
  let curY = y;
  rowBoxes.forEach((rb, i) => {
    if (i === 0) {
      rowYs.push(curY);
    } else {
      curY += rowBoxes[i - 1].bottomH + ROW_GAP + rb.topH;
      rowYs.push(curY);
    }
  });

  const firstY = rowYs[0];
  const lastY = rowYs[rowYs.length - 1];

  // Left vertical split line (only if NOT directly on main left power rail!)
  if (!atLeftRail && rowYs.length > 1) {
    parts.push(`<line x1="${splitX}" y1="${firstY - 1}" x2="${splitX}" y2="${lastY + 1}" stroke="#000000" stroke-width="2"/>`);
  }
  // Right vertical merge line (omitted for terminal parallel coils, matching TIA Portal V14!)
  if (!allBranchesEndWithCoil && rowYs.length > 1) {
    parts.push(`<line x1="${mergeX}" y1="${firstY - 1}" x2="${mergeX}" y2="${lastY + 1}" stroke="#000000" stroke-width="2"/>`);
  }

  // Render each branch row
  node.branches.forEach((sub, i) => {
    const ry = rowYs[i];
    const rb = rowBoxes[i];
    if (innerPadLeft > 0) {
      parts.push(`<line x1="${splitX}" y1="${ry}" x2="${contentStartX}" y2="${ry}" stroke="#000000" stroke-width="2"/>`);
    }
    parts.push(renderSeries(sub, contentStartX, ry, ctx, atLeftRail));
    const endX = contentStartX + rb.width;
    if (allBranchesEndWithCoil) {
      // Each parallel coil ends with its own right stop tick
      const tickX = mergeX + 8;
      parts.push(`<line x1="${endX}" y1="${ry}" x2="${tickX}" y2="${ry}" stroke="#000000" stroke-width="2"/>`);
      parts.push(`<line x1="${tickX}" y1="${ry - 3.5}" x2="${tickX}" y2="${ry + 3.5}" stroke="#000000" stroke-width="2"/>`);
    } else if (endX < mergeX) {
      parts.push(`<line x1="${endX}" y1="${ry}" x2="${mergeX}" y2="${ry}" stroke="#000000" stroke-width="2"/>`);
    }
  });

  return parts.join('');
}

function renderNode(
  node: LadNode,
  x: number,
  y: number,
  box: NodeBox,
  ctx: LayoutCtx,
  atLeftRail: boolean,
  isTerminal = false
): string {
  switch (node.kind) {
    case 'contact':
      return renderContact(node, x, y, box, ctx);
    case 'coil':
      return renderCoil(node, x, y, box, ctx);
    case 'timer':
      return renderTimer(node, x, y, box, ctx);
    case 'counter':
      return renderCounter(node, x, y, box, ctx);
    case 'compare':
      return renderCompare(node, x, y, box, ctx);
    case 'move':
      return renderMove(node, x, y, box, ctx);
    case 'call':
      return renderCall(node, x, y, box, ctx);
    case 'branch':
      return renderBranch(node, x, y, box, ctx, atLeftRail, isTerminal);
  }
}

function renderSeries(
  nodes: LadNode[],
  x: number,
  y: number,
  ctx: LayoutCtx,
  atLeftRail: boolean,
  isTopLevel = false
): string {
  let curX = x;
  const parts: string[] = [];
  nodes.forEach((n, idx) => {
    const isRailStart = atLeftRail && idx === 0;
    const isLast = isTopLevel && idx === nodes.length - 1;
    const b = measureNode(n, ctx, isRailStart);
    parts.push(renderNode(n, curX, y, b, ctx, isRailStart, isLast));
    curX += b.width;
  });
  return parts.join('');
}

/** Render one entire LadNetwork into a crisp, standalone TIA Portal V14 SVG */
export function renderNetworkToTiaSvg(
  net: LadNetwork,
  ctx: LayoutCtx,
  minCanvasWidth = 880
): string {
  const nodes = net.nodes;
  const hasTerminalCoil =
    nodes.length > 0 && nodes[nodes.length - 1].kind === 'coil';

  const bodyNodes = hasTerminalCoil ? nodes.slice(0, -1) : nodes;
  const coilNode = hasTerminalCoil ? (nodes[nodes.length - 1] as CoilNode) : null;

  const bodyBox = measureSeries(bodyNodes, ctx, true);
  const coilBox = coilNode ? measureNode(coilNode, ctx, false) : null;

  const contentMinW =
    RAIL_X +
    bodyBox.width +
    (coilBox ? 48 + coilBox.width + COIL_TAIL_W : 60) +
    RIGHT_PAD;
  const svgW = Math.max(minCanvasWidth, contentMinW);

  const topH = Math.max(bodyBox.topH, coilBox?.topH ?? 24, 34);
  const bottomH = Math.max(bodyBox.bottomH, coilBox?.bottomH ?? 16, 28);
  const wireY = topH + 10;
  const svgH = wireY + bottomH + 14;

  const parts: string[] = [];

  // Crisp pure white background
  parts.push(`<rect x="0" y="0" width="${svgW}" height="${svgH}" fill="#FFFFFF"/>`);

  // Main Left Power Rail (starts slightly above top wire, extends past lowest branch)
  parts.push(
    `<line x1="${RAIL_X}" y1="${Math.max(6, wireY - 36)}" x2="${RAIL_X}" y2="${svgH - 8}" stroke="#000000" stroke-width="2"/>`
  );

  if (nodes.length === 0) {
    // Empty rung horizontal line + end tick
    const endX = svgW - RIGHT_PAD;
    parts.push(`<line x1="${RAIL_X}" y1="${wireY}" x2="${endX}" y2="${wireY}" stroke="#000000" stroke-width="2"/>`);
    parts.push(`<line x1="${endX}" y1="${wireY - 3}" x2="${endX}" y2="${wireY + 3}" stroke="#000000" stroke-width="2"/>`);
  } else {
    // Render main body attached directly to RAIL_X
    const bodyEndX = RAIL_X + bodyBox.width;
    const lastNode = nodes[nodes.length - 1];
    const endsWithParallelCoils =
      !coilNode &&
      lastNode.kind === 'branch' &&
      lastNode.branches.every(
        (sub) => sub.length > 0 && sub[sub.length - 1].kind === 'coil'
      );

    if (bodyNodes.length > 0) {
      parts.push(renderSeries(bodyNodes, RAIL_X, wireY, ctx, true, !coilNode));
    }

    if (coilNode && coilBox) {
      // TIA Portal V14 signature: push terminal coil to the far right!
      const endTickX = svgW - RIGHT_PAD;
      const coilX = endTickX - COIL_TAIL_W - coilBox.width;
      // Connecting wire from bodyEndX to coilX
      parts.push(`<line x1="${bodyEndX}" y1="${wireY}" x2="${coilX}" y2="${wireY}" stroke="#000000" stroke-width="2"/>`);
      parts.push(renderCoil(coilNode, coilX, wireY, coilBox, ctx));
      // Right stub + tiny vertical end-cap tick
      parts.push(`<line x1="${coilX + coilBox.width}" y1="${wireY}" x2="${endTickX}" y2="${wireY}" stroke="#000000" stroke-width="2"/>`);
      parts.push(`<line x1="${endTickX}" y1="${wireY - 3.5}" x2="${endTickX}" y2="${wireY + 3.5}" stroke="#000000" stroke-width="2"/>`);
    } else if (!endsWithParallelCoils) {
      // Terminal timer / counter / move / call: clean tail wire to the right edge + tick
      const endTickX = svgW - RIGHT_PAD;
      parts.push(`<line x1="${bodyEndX}" y1="${wireY}" x2="${endTickX}" y2="${wireY}" stroke="#000000" stroke-width="2"/>`);
      parts.push(`<line x1="${endTickX}" y1="${wireY - 3.5}" x2="${endTickX}" y2="${wireY + 3.5}" stroke="#000000" stroke-width="2"/>`);
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}" shape-rendering="geometricPrecision">${parts.join(
    ''
  )}</svg>`;
}

// ============================================================================
// TIA Portal V14 Authentic 1:1 PLC Tag Table SVG Renderer
// ============================================================================

export function renderTagTableToTiaSvg(
  project: PlcProject,
  options?: { style?: 's7300' | 's7300-cmt' | 'full'; lang?: 'zh' | 'en' }
): string {
  const style = options?.style ?? 's7300';
  const lang = options?.lang ?? 'zh';

  // ---- Style A: Compact S7-300 TIA Portal V14 Default Tag Table ----
  if (style === 's7300' || style === 's7300-cmt') {
    const withComment = style === 's7300-cmt';
    const cols = withComment
      ? [
          { key: 'icon', label: '', w: 30 },
          { key: 'name', label: lang === 'zh' ? '名称' : 'Name', w: 230 },
          { key: 'type', label: lang === 'zh' ? '数据类型' : 'Data type', w: 135 },
          { key: 'addr', label: lang === 'zh' ? '地址' : 'Address', w: 120 },
          { key: 'cmt', label: lang === 'zh' ? '注释' : 'Comment', w: 210 },
        ]
      : [
          { key: 'icon', label: '', w: 30 },
          { key: 'name', label: lang === 'zh' ? '名称' : 'Name', w: 245 },
          { key: 'type', label: lang === 'zh' ? '数据类型' : 'Data type', w: 148 },
          { key: 'addr', label: lang === 'zh' ? '地址' : 'Address', w: 125 },
        ];

    const totalW = cols.reduce((s, c) => s + c.w, 0);
    const topTitleH = 20;
    const hdrH = 34;
    const rowH = 24;
    const totalH = topTitleH + hdrH + project.tags.length * rowH + 1;

    const parts: string[] = [];
    parts.push(`<rect x="0" y="0" width="${totalW}" height="${totalH}" fill="#FFFFFF"/>`);

    // Top "PLC 变量" grey-blue bar (#CDD4DE)
    parts.push(`<rect x="0" y="0" width="${totalW}" height="${topTitleH}" fill="#CDD4DE"/>`);
    parts.push(`<line x1="0" y1="${topTitleH}" x2="${totalW}" y2="${topTitleH}" stroke="#9EA7B3" stroke-width="1"/>`);
    parts.push(
      `<text x="4" y="14.5" font-size="12.5" font-weight="600" fill="#000000" font-family="${FONT_FAMILY}">${
        lang === 'zh' ? 'PLC 变量' : 'PLC tags'
      }</text>`
    );

    // Tall flat grey-blue column header (#D6DCE4)
    const hy = topTitleH;
    parts.push(`<rect x="0" y="${hy}" width="${totalW}" height="${hdrH}" fill="#D6DCE4"/>`);
    parts.push(`<line x1="0" y1="${hy + hdrH}" x2="${totalW}" y2="${hy + hdrH}" stroke="#A4ACB7" stroke-width="1"/>`);

    let hx = 0;
    for (const col of cols) {
      if (col.label) {
        parts.push(
          `<text x="${hx + 4}" y="${hy + 15}" font-size="12.5" fill="#000000" font-family="${FONT_FAMILY}">${escapeXml(
            col.label
          )}</text>`
        );
      }
      hx += col.w;
      if (hx < totalW) {
        parts.push(`<line x1="${hx}" y1="${hy}" x2="${hx}" y2="${hy + hdrH}" stroke="#A4ACB7" stroke-width="1"/>`);
      }
    }

    // Authentic 3D-shaded purple TIA V14 tag glyph in column 1
    const drawV14TagBadge = (ix: number, iy: number) =>
      `<g transform="translate(${ix}, ${iy})">` +
      `<polygon points="1,5.5 5.5,1 18,1 18,10 5.5,10" fill="#7D62B8" stroke="#4D3580" stroke-width="1"/>` +
      `<polygon points="2.2,5.5 5.8,2 17,2 17,5.5 2.2,5.5" fill="#A68FE0" opacity="0.55"/>` +
      `<circle cx="5.2" cy="5.5" r="1.4" fill="#FFFFFF" stroke="#4D3580" stroke-width="0.6"/>` +
      `<rect x="9" y="3.5" width="6.5" height="4" fill="#FFFFFF" opacity="0.85"/>` +
      `</g>`;

    project.tags.forEach((tag, idx) => {
      const ry = hy + hdrH + idx * rowH;
      const textY = ry + 16.5;
      parts.push(`<rect x="0" y="${ry}" width="${totalW}" height="${rowH}" fill="#FFFFFF"/>`);
      parts.push(`<line x1="0" y1="${ry + rowH}" x2="${totalW}" y2="${ry + rowH}" stroke="#B8BFC9" stroke-width="1"/>`);

      let rx = 0;
      for (const col of cols) {
        if (col.key === 'icon') {
          parts.push(drawV14TagBadge(rx + 5, ry + 6.5));
        } else if (col.key === 'name') {
          parts.push(
            `<text x="${rx + 24}" y="${textY}" font-size="13" fill="#000000" font-family="${FONT_FAMILY}">${escapeXml(
              tag.name
            )}</text>`
          );
        } else if (col.key === 'type') {
          parts.push(
            `<text x="${rx + 4}" y="${textY}" font-size="13" fill="#000000" font-family="${FONT_FAMILY}">${escapeXml(
              tag.dataType
            )}</text>`
          );
        } else if (col.key === 'addr') {
          parts.push(
            `<text x="${rx + 4}" y="${textY}" font-size="13" fill="#000000" font-family="${FONT_FAMILY}">${escapeXml(
              tag.address
            )}</text>`
          );
        } else if (col.key === 'cmt') {
          parts.push(
            `<text x="${rx + 4}" y="${textY}" font-size="12.5" fill="#000000" font-family="${FONT_FAMILY}">${escapeXml(
              tag.comment || ''
            )}</text>`
          );
        }
        rx += col.w;
        if (rx < totalW) {
          parts.push(`<line x1="${rx}" y1="${ry}" x2="${rx}" y2="${ry + rowH}" stroke="#B8BFC9" stroke-width="1"/>`);
        }
      }
    });

    parts.push(`<rect x="0.5" y="0.5" width="${totalW - 1}" height="${totalH - 1}" fill="none" stroke="#9EA7B3" stroke-width="1"/>`);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}" shape-rendering="geometricPrecision">${parts.join(
      ''
    )}</svg>`;
  }

  // ---- Style B: Full TIA Portal Window PLC Tags View (breadcrumb + tabs + checkboxes + <Add new>) ----
  const showChrome = true;

  const cols =
    lang === 'zh'
      ? [
          { key: 'idx', label: '', w: 34 },
          { key: 'name', label: '名称', w: 195 },
          { key: 'table', label: '变量表', w: 112 },
          { key: 'type', label: '数据类型', w: 90 },
          { key: 'addr', label: '地址', w: 105 },
          { key: 'retain', label: '保持', w: 48 },
          { key: 'vis', label: '从 HMI 可见', w: 78 },
          { key: 'acc', label: '从 HMI 可访问', w: 86 },
          { key: 'cmt', label: '注释', w: 232 },
        ]
      : [
          { key: 'idx', label: '', w: 34 },
          { key: 'name', label: 'Name', w: 195 },
          { key: 'table', label: 'Tag table', w: 112 },
          { key: 'type', label: 'Data type', w: 90 },
          { key: 'addr', label: 'Address', w: 105 },
          { key: 'retain', label: 'Retain', w: 48 },
          { key: 'vis', label: 'Visibl...', w: 78 },
          { key: 'acc', label: 'Acces...', w: 86 },
          { key: 'cmt', label: 'Comment', w: 232 },
        ];

  const totalW = cols.reduce((s, c) => s + c.w, 0);
  const chromeTopH = showChrome ? 98 : 0; // dark breadcrumb + tabs + mini toolbar + section label
  const headerH = 23;
  const rowH = 22;
  const rowCount = project.tags.length + 1; // +1 for <添加新行> / <Add new>
  const tableH = headerH + rowCount * rowH + 2;
  const totalH = chromeTopH + tableH;

  const parts: string[] = [];
  parts.push(
    `<defs>
      <linearGradient id="tiaDarkBar" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#32465D"/>
        <stop offset="100%" stop-color="#223346"/>
      </linearGradient>
      <linearGradient id="tiaHdrGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#ECEFF3"/>
        <stop offset="100%" stop-color="#DCE0E7"/>
      </linearGradient>
      <linearGradient id="tiaChkBlue" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#4A90D9"/>
        <stop offset="100%" stop-color="#2262A8"/>
      </linearGradient>
    </defs>`
  );

  // Pure white canvas
  parts.push(`<rect x="0" y="0" width="${totalW}" height="${totalH}" fill="#FFFFFF"/>`);

  if (showChrome) {
    // 1. Dark TIA Portal breadcrumb bar (26px)
    parts.push(`<rect x="0" y="0" width="${totalW}" height="26" fill="url(#tiaDarkBar)"/>`);
    const crumb =
      lang === 'zh'
        ? `${project.name || 'Project'}  ▸  PLC_1 [CPU 314C-2 PN/DP]  ▸  PLC 变量  ▸  默认变量表`
        : `${project.name || 'Project'}  ▸  PLC_1 [CPU 314C-2 PN/DP]  ▸  PLC tags`;
    parts.push(
      `<text x="10" y="17" font-size="12" font-weight="600" fill="#FFFFFF" font-family="${FONT_FAMILY}">${escapeXml(
        crumb
      )}</text>`
    );

    // 2. Right-aligned Tabs strip (y=26..50)
    parts.push(`<rect x="0" y="26" width="${totalW}" height="24" fill="#DFE3E9"/>`);
    parts.push(`<line x1="0" y1="50" x2="${totalW}" y2="50" stroke="#B7BEC9" stroke-width="1"/>`);

    const tab1 = lang === 'zh' ? '变量' : 'Tags';
    const tab2 = lang === 'zh' ? '用户常量' : 'User constants';
    const tab3 = lang === 'zh' ? '系统常量' : 'System constants';
    const t3W = 112;
    const t2W = 104;
    const t1W = 78;
    const t3X = totalW - t3W - 8;
    const t2X = t3X - t2W - 2;
    const t1X = t2X - t1W - 2;

    // Inactive tabs 2 & 3
    parts.push(`<rect x="${t2X}" y="29" width="${t2W}" height="21" fill="#E6E9EE" stroke="#B7BEC9" stroke-width="1"/>`);
    parts.push(`<text x="${t2X + t2W / 2}" y="43.5" text-anchor="middle" font-size="11.5" fill="#4B5563" font-family="${FONT_FAMILY}">${tab2}</text>`);
    parts.push(`<rect x="${t3X}" y="29" width="${t3W}" height="21" fill="#E6E9EE" stroke="#B7BEC9" stroke-width="1"/>`);
    parts.push(`<text x="${t3X + t3W / 2}" y="43.5" text-anchor="middle" font-size="11.5" fill="#4B5563" font-family="${FONT_FAMILY}">${tab3}</text>`);

    // Active tab 1 (white, blends into toolbar below)
    parts.push(`<rect x="${t1X}" y="28" width="${t1W}" height="23" fill="#F3F5F8" stroke="#A8B0BD" stroke-width="1"/>`);
    parts.push(`<line x1="${t1X + 1}" y1="50" x2="${t1X + t1W - 1}" y2="50" stroke="#F3F5F8" stroke-width="2"/>`);
    // Mini purple tag icon on tab
    parts.push(`<rect x="${t1X + 12}" y="36" width="9" height="7" rx="1" fill="#6F3FA8"/>`);
    parts.push(`<circle cx="${t1X + 15}" cy="39.5" r="1.2" fill="#FFFFFF"/>`);
    parts.push(`<text x="${t1X + 26}" y="43.5" font-size="11.5" font-weight="700" fill="#000000" font-family="${FONT_FAMILY}">${tab1}</text>`);

    // 3. Mini icon toolbar strip (y=50..76)
    parts.push(`<rect x="0" y="50" width="${totalW}" height="26" fill="#F3F5F8"/>`);
    parts.push(`<line x1="0" y1="76" x2="${totalW}" y2="76" stroke="#C7CDD6" stroke-width="1"/>`);
    // Subtle authentic mini icons (Add / Export / Import / Monitor glasses)
    // Export icon
    parts.push(`<rect x="14" y="57" width="11" height="12" fill="#FFFFFF" stroke="#6B7280" stroke-width="1"/>`);
    parts.push(`<path d="M 19 63 L 28 63 M 25 60 L 28 63 L 25 66" stroke="#2563EB" stroke-width="1.5" fill="none"/>`);
    // Import icon
    parts.push(`<rect x="38" y="57" width="11" height="12" fill="#FFFFFF" stroke="#6B7280" stroke-width="1"/>`);
    parts.push(`<path d="M 48 63 L 39 63 M 42 60 L 39 63 L 42 66" stroke="#16A34A" stroke-width="1.5" fill="none"/>`);
    // Separator
    parts.push(`<line x1="58" y1="55" x2="58" y2="71" stroke="#CBD2DC" stroke-width="1"/>`);
    // Monitor glasses icon
    parts.push(`<circle cx="71" cy="64" r="4" fill="#FFFFFF" stroke="#475569" stroke-width="1.4"/>`);
    parts.push(`<circle cx="82" cy="64" r="4" fill="#FFFFFF" stroke="#475569" stroke-width="1.4"/>`);
    parts.push(`<line x1="75" y1="64" x2="78" y2="64" stroke="#475569" stroke-width="1.4"/>`);

    // 4. Section title bar (y=76..98)
    parts.push(`<rect x="0" y="76" width="${totalW}" height="22" fill="#E3E7EE"/>`);
    parts.push(`<line x1="0" y1="98" x2="${totalW}" y2="98" stroke="#BDC4CE" stroke-width="1"/>`);
    parts.push(
      `<text x="12" y="91" font-size="12" font-weight="700" fill="#000000" font-family="${FONT_FAMILY}">${
        lang === 'zh' ? '默认变量表' : 'PLC tags'
      }</text>`
    );
  }

  // Table Header Row
  const ty0 = chromeTopH;
  parts.push(`<rect x="0" y="${ty0}" width="${totalW}" height="${headerH}" fill="url(#tiaHdrGrad)"/>`);
  parts.push(`<line x1="0" y1="${ty0}" x2="${totalW}" y2="${ty0}" stroke="#B8C0CC" stroke-width="1"/>`);
  parts.push(`<line x1="0" y1="${ty0 + headerH}" x2="${totalW}" y2="${ty0 + headerH}" stroke="#B8C0CC" stroke-width="1"/>`);

  let cx = 0;
  for (const col of cols) {
    if (col.label) {
      parts.push(
        `<text x="${cx + 6}" y="${ty0 + 15.5}" font-size="11.5" fill="#1F2937" font-family="${FONT_FAMILY}">${escapeXml(
          col.label
        )}</text>`
      );
    }
    cx += col.w;
    parts.push(`<line x1="${cx}" y1="${ty0}" x2="${cx}" y2="${ty0 + headerH}" stroke="#C5CBD4" stroke-width="1"/>`);
  }

  const drawCheckbox = (xCenter: number, yCenter: number, checked: boolean, disabled = false) => {
    const s = 12;
    const bx = xCenter - s / 2;
    const by = yCenter - s / 2;
    if (disabled) {
      return (
        `<rect x="${bx}" y="${by}" width="${s}" height="${s}" rx="1.5" fill="#ECEFF3" stroke="#C2C8D2" stroke-width="1"/>` +
        (checked
          ? `<path d="M ${bx + 2.5} ${by + 6} L ${bx + 5} ${by + 8.8} L ${bx + 9.5} ${by + 3.2}" stroke="#8B94A3" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`
          : '')
      );
    }
    if (checked) {
      return (
        `<rect x="${bx}" y="${by}" width="${s}" height="${s}" rx="1.5" fill="url(#tiaChkBlue)" stroke="#1B528F" stroke-width="1"/>` +
        `<path d="M ${bx + 2.5} ${by + 6} L ${bx + 5} ${by + 8.8} L ${bx + 9.5} ${by + 3.2}" stroke="#FFFFFF" stroke-width="1.7" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`
      );
    }
    return `<rect x="${bx}" y="${by}" width="${s}" height="${s}" rx="1.5" fill="#F4F6F9" stroke="#B6BFC9" stroke-width="1"/>`;
  };

  // Authentic Siemens TIA Portal purple PLC Tag icon (left of tag name)
  const drawTagIcon = (ix: number, iy: number) =>
    `<g transform="translate(${ix}, ${iy})">` +
    `<polygon points="0,4 3.5,0.5 13,0.5 13,7.5 3.5,7.5" fill="#6F3FA8"/>` +
    `<circle cx="3.5" cy="4" r="1.1" fill="#FFFFFF"/>` +
    `<rect x="6" y="2.3" width="5" height="3.4" fill="#FFFFFF" opacity="0.85"/>` +
    `</g>`;

  // Data rows
  project.tags.forEach((tag, idx) => {
    const ry = ty0 + headerH + idx * rowH;
    const midY = ry + rowH / 2;
    const textY = ry + 15;
    // Row background (white) + row index gutter (#E8ECF1)
    parts.push(`<rect x="0" y="${ry}" width="${totalW}" height="${rowH}" fill="#FFFFFF"/>`);
    parts.push(`<rect x="0" y="${ry}" width="${cols[0].w}" height="${rowH}" fill="#E6EAEF"/>`);
    parts.push(`<line x1="0" y1="${ry + rowH}" x2="${totalW}" y2="${ry + rowH}" stroke="#D5DAE2" stroke-width="1"/>`);

    let x = 0;
    for (const col of cols) {
      if (col.key === 'idx') {
        parts.push(
          `<text x="${x + 6}" y="${textY}" font-size="11.5" fill="#4B5563" font-family="${FONT_FAMILY}">${idx + 1}</text>`
        );
      } else if (col.key === 'name') {
        parts.push(drawTagIcon(x + 6, ry + 7));
        parts.push(
          `<text x="${x + 24}" y="${textY}" font-size="12" fill="#000000" font-family="${FONT_FAMILY}">${escapeXml(
            tag.name
          )}</text>`
        );
      } else if (col.key === 'table') {
        parts.push(
          `<text x="${x + 6}" y="${textY}" font-size="12" fill="#000000" font-family="${FONT_FAMILY}">${
            lang === 'zh' ? '默认变量表' : 'Default tag table'
          }</text>`
        );
      } else if (col.key === 'type') {
        parts.push(
          `<text x="${x + 6}" y="${textY}" font-size="12" fill="#000000" font-family="${FONT_FAMILY}">${escapeXml(
            tag.dataType
          )}</text>`
        );
      } else if (col.key === 'addr') {
        parts.push(
          `<text x="${x + 6}" y="${textY}" font-size="12" fill="#000000" font-family="${FONT_FAMILY}">${escapeXml(
            tag.address
          )}</text>`
        );
      } else if (col.key === 'retain') {
        parts.push(drawCheckbox(x + col.w / 2, midY, false, false));
      } else if (col.key === 'vis') {
        parts.push(drawCheckbox(x + col.w / 2, midY, true, false));
      } else if (col.key === 'acc') {
        parts.push(drawCheckbox(x + col.w / 2, midY, true, false));
      } else if (col.key === 'cmt') {
        parts.push(
          `<text x="${x + 6}" y="${textY}" font-size="12" fill="#000000" font-family="${FONT_FAMILY}">${escapeXml(
            tag.comment || ''
          )}</text>`
        );
      }
      x += col.w;
      parts.push(`<line x1="${x}" y1="${ry}" x2="${x}" y2="${ry + rowH}" stroke="#D5DAE2" stroke-width="1"/>`);
    }
  });

  // Ghost <添加新行> / <Add new> bottom row (exact TIA Portal V14 signature!)
  const ghostY = ty0 + headerH + project.tags.length * rowH;
  const ghostMidY = ghostY + rowH / 2;
  parts.push(`<rect x="0" y="${ghostY}" width="${totalW}" height="${rowH}" fill="#F7F8FA"/>`);
  parts.push(`<rect x="0" y="${ghostY}" width="${cols[0].w}" height="${rowH}" fill="#E6EAEF"/>`);
  parts.push(`<line x1="0" y1="${ghostY + rowH}" x2="${totalW}" y2="${ghostY + rowH}" stroke="#C5CBD4" stroke-width="1"/>`);

  let gx = 0;
  for (const col of cols) {
    if (col.key === 'idx') {
      parts.push(
        `<text x="${gx + 6}" y="${ghostY + 15}" font-size="11.5" fill="#6B7280" font-family="${FONT_FAMILY}">${
          project.tags.length + 1
        }</text>`
      );
    } else if (col.key === 'name') {
      parts.push(
        `<text x="${gx + 24}" y="${ghostY + 15}" font-size="11.5" fill="#9CA3AF" font-family="${FONT_FAMILY}">${
          lang === 'zh' ? '&lt;添加新行&gt;' : '&lt;Add new&gt;'
        }</text>`
      );
    } else if (col.key === 'retain') {
      parts.push(drawCheckbox(gx + col.w / 2, ghostMidY, false, true));
    } else if (col.key === 'vis' || col.key === 'acc') {
      parts.push(drawCheckbox(gx + col.w / 2, ghostMidY, true, true));
    }
    gx += col.w;
    parts.push(`<line x1="${gx}" y1="${ghostY}" x2="${gx}" y2="${ghostY + rowH}" stroke="#DDE1E8" stroke-width="1"/>`);
  }

  // Outer frame border
  parts.push(`<rect x="0.5" y="0.5" width="${totalW - 1}" height="${totalH - 1}" fill="none" stroke="#B6BDC8" stroke-width="1"/>`);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}" shape-rendering="geometricPrecision">${parts.join(
    ''
  )}</svg>`;
}

// ============================================================================
// Standalone TIA Portal V14 HTML Generator (LAD + PLC Tags + 3x PNG + Print)
// ============================================================================

export function exportProjectToTiaV14Html(
  project: PlcProject,
  initialSection: 'lad' | 'tags' | 'both' = 'lad'
): string {
  const dbInstances = collectDbInstances(project.blocks);
  const ctx: LayoutCtx = {
    tags: project.tags,
    dbInstances,
    blocks: project.blocks,
  };

  const tagSvgS7300Zh = renderTagTableToTiaSvg(project, { style: 's7300', lang: 'zh' });
  const tagSvgS7300CmtZh = renderTagTableToTiaSvg(project, { style: 's7300-cmt', lang: 'zh' });
  const tagSvgFullZh = renderTagTableToTiaSvg(project, { style: 'full', lang: 'zh' });
  const tagSvgS7300En = renderTagTableToTiaSvg(project, { style: 's7300', lang: 'en' });
  const tagSvgS7300CmtEn = renderTagTableToTiaSvg(project, { style: 's7300-cmt', lang: 'en' });
  const tagSvgFullEn = renderTagTableToTiaSvg(project, { style: 'full', lang: 'en' });
  const safeTagFile = `${project.name || 'PLC'}_TIA_V14_默认变量表`.replace(
    /[\\/:*?"<>|]/g,
    '_'
  );

  const nonEmptyBlocks = project.blocks.filter(
    (b) =>
      b.type === 'OB1' ||
      b.networks.some((n) => n.nodes.length > 0)
  );

  const blockTabsHtml = nonEmptyBlocks
    .map((b) => {
      const code = b.type === 'FC' ? `FC${b.number}` : b.type;
      return `<option value="${escapeXml(b.id)}">${escapeXml(b.name)} [${code}]</option>`;
    })
    .join('');

  const blocksHtml = nonEmptyBlocks
    .map((blk) => {
      const code = blk.type === 'FC' ? `FC${blk.number}` : blk.type;
      const netsHtml = blk.networks
        .map((net, idx) => {
          const svg = renderNetworkToTiaSvg(net, ctx, 1020);
          const safeFile = `${project.name}_${code}_程序段${idx + 1}`.replace(
            /[\\/:*?"<>|]/g,
            '_'
          );
          const commentText = net.comment?.trim()
            ? `<span class="comment-val">${escapeXml(net.comment)}</span>`
            : `<span class="comment-placeholder">注释</span>`;

          return `
          <section class="tia-network" data-net-index="${idx + 1}" data-filename="${escapeXml(safeFile)}">
            <div class="tia-net-header" onclick="toggleNet(this)">
              <span class="tia-triangle">▼</span>
              <span class="tia-net-num">程序段 ${idx + 1} :</span>
              <span class="tia-net-title">${escapeXml(net.title || '')}</span>
              <button type="button" class="net-png-btn no-capture" onclick="event.stopPropagation(); downloadNetPng(this.closest('.tia-network'))" title="导出本段为 3x 高清 PNG 图片">保存 PNG</button>
            </div>
            <div class="tia-net-body">
              <div class="tia-net-comment">${commentText}</div>
              <div class="tia-net-svg-wrap">
                ${svg}
              </div>
            </div>
          </section>`;
        })
        .join('\n');

      return `
      <div class="tia-block-section" data-block-id="${escapeXml(blk.id)}">
        <div class="tia-block-tabbar no-pure">
          <span class="tia-block-tab">${escapeXml(blk.name)} [${code}]</span>
          <span class="tia-block-lang">LAD — CPU 314C-2 PN/DP</span>
        </div>
        ${netsHtml || '<div class="empty-block">（该程序块暂无程序段）</div>'}
      </div>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeXml(project.name)} — TIA Portal V14 梯形图视图</title>
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: #FFFFFF;
    color: #000000;
    font-family: 'Segoe UI', 'Microsoft YaHei', 'SimSun', Arial, sans-serif;
    font-size: 12px;
    -webkit-font-smoothing: antialiased;
  }

  /* Floating Helper Toolbar (hidden on print / when toggled off for screenshots) */
  .helper-bar {
    position: sticky;
    top: 0;
    z-index: 100;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 7px 14px;
    background: #253649;
    color: #F1F5F9;
    border-bottom: 1px solid #16222E;
    font-size: 12px;
  }
  .helper-group {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .helper-brand {
    font-weight: 700;
    color: #5EEAD4;
    margin-right: 6px;
  }
  .helper-bar button, .helper-bar select {
    background: rgba(255,255,255,0.12);
    border: 1px solid rgba(255,255,255,0.26);
    color: #FFFFFF;
    padding: 4px 10px;
    border-radius: 3px;
    font-size: 12px;
    cursor: pointer;
    font-family: inherit;
  }
  .helper-bar select option { color: #0F172A; background: #FFFFFF; }
  .helper-bar button:hover { background: rgba(255,255,255,0.22); }
  .helper-bar button.btn-active {
    background: #0D9488;
    border-color: #2DD4BF;
    font-weight: 600;
  }
  .restore-bar-btn {
    display: none;
    position: fixed;
    right: 12px;
    bottom: 12px;
    z-index: 200;
    background: rgba(37, 54, 73, 0.85);
    color: #fff;
    border: none;
    border-radius: 4px;
    padding: 5px 10px;
    font-size: 11px;
    cursor: pointer;
    opacity: 0.45;
  }
  .restore-bar-btn:hover { opacity: 1; }
  body.hide-toolbar .helper-bar { display: none; }
  body.hide-toolbar .restore-bar-btn { display: block; }
  body.hide-toolbar .net-png-btn { display: none !important; }

  /* TIA Portal V14 Canvas */
  .tia-page {
    width: 100%;
    background: #FFFFFF;
    padding: 0 0 40px 0;
  }

  .tia-block-tabbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: #E8ECF2;
    border-bottom: 1px solid #C2C8D1;
    padding: 4px 14px 0;
    margin-bottom: 2px;
  }
  .tia-block-tab {
    background: #FFFFFF;
    border: 1px solid #BFC6D0;
    border-bottom: 1px solid #FFFFFF;
    padding: 4px 12px;
    font-weight: 700;
    font-size: 12px;
    color: #000000;
    position: relative;
    top: 1px;
  }
  .tia-block-lang {
    font-size: 11px;
    color: #556070;
    padding-bottom: 4px;
  }

  .tia-network {
    background: #FFFFFF;
    page-break-inside: avoid;
    break-inside: avoid;
    margin-bottom: 6px;
  }

  /* Exact TIA Portal V14 grey network bar */
  .tia-net-header {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 23px;
    padding: 0 10px 0 6px;
    background: linear-gradient(180deg, #DDE1E7 0%, #D0D5DC 100%);
    border-top: 1px solid #C4C9D1;
    border-bottom: 1px solid #C0C5CE;
    color: #000000;
    font-size: 12px;
    cursor: pointer;
    user-select: none;
  }
  .tia-triangle {
    font-size: 9px;
    width: 14px;
    text-align: center;
    color: #000000;
    transition: transform 0.12s;
  }
  .tia-network.collapsed .tia-triangle { transform: rotate(-90deg); }
  .tia-network.collapsed .tia-net-body { display: none; }
  .tia-net-num {
    font-weight: 700;
    white-space: nowrap;
  }
  .tia-net-title {
    font-weight: 400;
    color: #000000;
    flex: 1;
  }

  .net-png-btn {
    background: #FFFFFF;
    border: 1px solid #9AA4B2;
    color: #1E293B;
    border-radius: 3px;
    padding: 1px 8px;
    font-size: 11px;
    cursor: pointer;
    opacity: 0;
    transition: opacity 0.12s;
  }
  .tia-network:hover .net-png-btn { opacity: 1; }
  .net-png-btn:hover { background: #E0F2FE; border-color: #0284C7; color: #0369A1; }

  /* Exact TIA Portal V14 comment strip below network header */
  .tia-net-comment {
    margin: 4px 18px 6px 24px;
    max-width: 978px;
    min-height: 22px;
    padding: 3px 6px;
    border-top: 1px solid #E1E4E8;
    border-bottom: 1px solid #D4D8DF;
    font-size: 12px;
    color: #000000;
    background: #FFFFFF;
  }
  .comment-placeholder {
    color: #9A9FA6;
  }

  .tia-net-svg-wrap {
    overflow-x: auto;
    padding: 2px 8px 6px 0;
    background: #FFFFFF;
  }
  .tia-net-svg-wrap svg {
    display: block;
    max-width: 100%;
    height: auto;
  }

  /* Pure White Mode (compact ladder only: no headers/comments) */
  body.pure-mode .tia-net-header,
  body.pure-mode .tia-net-comment,
  body.pure-mode .no-pure {
    display: none;
  }
  body.pure-mode .tia-network {
    margin-bottom: 18px;
    border-bottom: 1px dashed #ECEFF3;
    padding-bottom: 10px;
    position: relative;
  }
  body.pure-mode .tia-net-svg-wrap {
    padding: 6px 8px;
  }

  /* Hide empty comments option */
  body.hide-empty-comments .tia-net-comment:has(.comment-placeholder) {
    display: none;
  }

  /* Section visibility: LAD vs PLC Tags vs Both */
  body[data-section="lad"] #sectionTags { display: none; }
  body[data-section="tags"] #sectionLad { display: none; }

  .tags-section-wrap {
    padding: 12px 16px 24px;
    background: #FFFFFF;
  }
  .tags-section-wrap svg {
    display: block;
    max-width: 100%;
    height: auto;
  }
  .tag-variant { display: none; }
  body[data-tag-style="s7300"][data-tag-lang="zh"] .tag-variant.zh-s7300,
  body[data-tag-style="s7300-cmt"][data-tag-lang="zh"] .tag-variant.zh-s7300-cmt,
  body[data-tag-style="full"][data-tag-lang="zh"] .tag-variant.zh-full,
  body[data-tag-style="s7300"][data-tag-lang="en"] .tag-variant.en-s7300,
  body[data-tag-style="s7300-cmt"][data-tag-lang="en"] .tag-variant.en-s7300-cmt,
  body[data-tag-style="full"][data-tag-lang="en"] .tag-variant.en-full {
    display: block;
  }

  .empty-block {
    padding: 24px;
    color: #64748B;
    font-size: 12px;
  }

  @media print {
    .helper-bar, .restore-bar-btn, .net-png-btn { display: none !important; }
    body { background: #FFFFFF; }
  }
</style>
</head>
<body data-section="${initialSection}" data-tag-style="s7300" data-tag-lang="zh">
  <div class="helper-bar">
    <div class="helper-group">
      <span class="helper-brand">TIA Portal V14 视图</span>
      <button type="button" id="btnSecLad" class="${initialSection === 'lad' ? 'btn-active' : ''}" onclick="setSection('lad')">梯形图 (LAD)</button>
      <button type="button" id="btnSecTags" class="${initialSection === 'tags' ? 'btn-active' : ''}" onclick="setSection('tags')">默认变量表</button>
      <button type="button" id="btnSecBoth" class="${initialSection === 'both' ? 'btn-active' : ''}" onclick="setSection('both')">同时显示</button>
      <select id="blockFilter" onchange="filterBlock(this.value)">
        <option value="__ALL__">全部程序块</option>
        ${blockTabsHtml}
      </select>
      <button type="button" id="btnModeFull" class="btn-active" onclick="setViewMode('full')">LAD 含标题栏</button>
      <button type="button" id="btnModePure" onclick="setViewMode('pure')">LAD 纯净白底</button>
      <button type="button" id="btnToggleEmptyCmt" onclick="toggleEmptyComments()">隐藏空注释</button>
      <select id="tagStyleSelect" onchange="setTagStyle(this.value)" title="切换变量表样式">
        <option value="s7300">变量表: S7-300 精简（默认）</option>
        <option value="s7300-cmt">变量表: S7-300 含注释列</option>
        <option value="full">变量表: 博途完整窗口（含勾选框）</option>
      </select>
      <button type="button" id="btnTagLang" onclick="toggleTagLang()">中/EN</button>
    </div>
    <div class="helper-group">
      <button type="button" onclick="downloadTagTablePng()">保存变量表 PNG</button>
      <button type="button" onclick="downloadAllPngs()">导出全部梯形图 PNG</button>
      <button type="button" onclick="window.print()">打印 / PDF</button>
      <button type="button" onclick="document.body.classList.add('hide-toolbar')" title="隐藏顶部工具栏方便直接用 PixPin/微信截图，右下角可随时恢复">隐藏工具栏</button>
    </div>
  </div>

  <button type="button" class="restore-bar-btn" onclick="document.body.classList.remove('hide-toolbar')">显示工具栏</button>

  <main class="tia-page">
    <div id="sectionTags" class="tags-section-wrap" data-filename="${escapeXml(safeTagFile)}">
      <div class="tag-variant zh-s7300">${tagSvgS7300Zh}</div>
      <div class="tag-variant zh-s7300-cmt">${tagSvgS7300CmtZh}</div>
      <div class="tag-variant zh-full">${tagSvgFullZh}</div>
      <div class="tag-variant en-s7300">${tagSvgS7300En}</div>
      <div class="tag-variant en-s7300-cmt">${tagSvgS7300CmtEn}</div>
      <div class="tag-variant en-full">${tagSvgFullEn}</div>
    </div>
    <div id="sectionLad">
      ${blocksHtml}
    </div>
  </main>

  <script>
    function setSection(sec) {
      document.body.setAttribute('data-section', sec);
      document.getElementById('btnSecLad').classList.toggle('btn-active', sec === 'lad');
      document.getElementById('btnSecTags').classList.toggle('btn-active', sec === 'tags');
      document.getElementById('btnSecBoth').classList.toggle('btn-active', sec === 'both');
    }

    function setTagStyle(style) {
      document.body.setAttribute('data-tag-style', style);
    }

    function toggleTagLang() {
      const cur = document.body.getAttribute('data-tag-lang') === 'en' ? 'zh' : 'en';
      document.body.setAttribute('data-tag-lang', cur);
      document.getElementById('btnTagLang').textContent = cur === 'zh' ? '中/EN (中文)' : '中/EN (EN)';
    }

    function toggleNet(hdr) {
      hdr.closest('.tia-network').classList.toggle('collapsed');
    }

    function setViewMode(mode) {
      document.body.classList.toggle('pure-mode', mode === 'pure');
      document.getElementById('btnModeFull').classList.toggle('btn-active', mode === 'full');
      document.getElementById('btnModePure').classList.toggle('btn-active', mode === 'pure');
    }

    function toggleEmptyComments() {
      const active = document.body.classList.toggle('hide-empty-comments');
      document.getElementById('btnToggleEmptyCmt').classList.toggle('btn-active', active);
    }

    function filterBlock(id) {
      document.querySelectorAll('.tia-block-section').forEach(sec => {
        sec.style.display = (id === '__ALL__' || sec.dataset.blockId === id) ? '' : 'none';
      });
    }

    function downloadTagTablePng(scale = 3) {
      const wrap = document.getElementById('sectionTags');
      const style = document.body.getAttribute('data-tag-style') || 's7300';
      const lang = document.body.getAttribute('data-tag-lang') || 'zh';
      const variantCls = lang + '-' + style;
      const svg = wrap.querySelector('.tag-variant.' + variantCls + ' svg');
      if (!svg) return;
      const w = parseFloat(svg.getAttribute('width')) || 980;
      const h = parseFloat(svg.getAttribute('height')) || 320;
      const xml = new XMLSerializer().serializeToString(svg);
      const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = function () {
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(w * scale);
        canvas.height = Math.ceil(h * scale);
        const c = canvas.getContext('2d');
        c.scale(scale, scale);
        c.fillStyle = '#FFFFFF';
        c.fillRect(0, 0, w, h);
        c.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        const a = document.createElement('a');
        a.href = canvas.toDataURL('image/png');
        a.download = (wrap.dataset.filename || 'PLC_Tags') + '.png';
        a.click();
      };
      img.src = url;
    }

    function downloadNetPng(netEl, scale = 3) {
      const svg = netEl.querySelector('svg');
      if (!svg) return;
      const includeHeader = !document.body.classList.contains('pure-mode');
      const filename = (netEl.dataset.filename || 'network') + '.png';

      const w = parseFloat(svg.getAttribute('width')) || 920;
      const h = parseFloat(svg.getAttribute('height')) || 120;
      const headerH = includeHeader ? 23 : 0;

      const xml = new XMLSerializer().serializeToString(svg);
      const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = function () {
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(w * scale);
        canvas.height = Math.ceil((h + headerH) * scale);
        const c = canvas.getContext('2d');
        c.scale(scale, scale);
        c.fillStyle = '#FFFFFF';
        c.fillRect(0, 0, w, h + headerH);

        if (includeHeader) {
          const grad = c.createLinearGradient(0, 0, 0, headerH);
          grad.addColorStop(0, '#DDE1E7');
          grad.addColorStop(1, '#D0D5DC');
          c.fillStyle = grad;
          c.fillRect(0, 0, w, headerH);
          c.strokeStyle = '#C0C5CE';
          c.lineWidth = 1;
          c.beginPath();
          c.moveTo(0, 0.5); c.lineTo(w, 0.5);
          c.moveTo(0, headerH - 0.5); c.lineTo(w, headerH - 0.5);
          c.stroke();

          const numText = netEl.querySelector('.tia-net-num')?.textContent || '';
          const titleText = netEl.querySelector('.tia-net-title')?.textContent || '';
          c.fillStyle = '#000000';
          c.font = '9px "Segoe UI", "Microsoft YaHei", sans-serif';
          c.fillText('▼', 8, 15);
          c.font = 'bold 12px "Segoe UI", "Microsoft YaHei", sans-serif';
          c.fillText(numText, 24, 15.5);
          const numW = c.measureText(numText).width;
          c.font = '12px "Segoe UI", "Microsoft YaHei", sans-serif';
          c.fillText(titleText, 24 + numW + 8, 15.5);
        }

        c.drawImage(img, 0, headerH, w, h);
        URL.revokeObjectURL(url);
        const a = document.createElement('a');
        a.href = canvas.toDataURL('image/png');
        a.download = filename;
        a.click();
      };
      img.src = url;
    }

    function downloadAllPngs() {
      const nets = Array.from(document.querySelectorAll('.tia-block-section'))
        .filter(sec => sec.style.display !== 'none')
        .flatMap(sec => Array.from(sec.querySelectorAll('.tia-network')));
      nets.forEach((n, idx) => {
        setTimeout(() => downloadNetPng(n, 3), idx * 220);
      });
    }
  </script>
</body>
</html>`;
}
