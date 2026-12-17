import { CounterType, LadNetwork, LadNode, ProgramBlock, TimerType } from './types';

/** Deep-clone a LadNode with fresh unique IDs (for Ctrl+C / Ctrl+V) */
export function cloneNodeWithNewIds(node: LadNode): LadNode {
  if (node.kind === 'branch') {
    return {
      ...node,
      id: genId('br'),
      branches: node.branches.map((b) => b.map((c) => cloneNodeWithNewIds(c))),
    };
  }
  return { ...node, id: genId(node.kind.slice(0, 3)) };
}

/** Deep-clone an entire LadNetwork with fresh unique IDs */
export function cloneNetworkWithNewIds(net: LadNetwork): LadNetwork {
  return {
    ...net,
    id: genId('net'),
    nodes: net.nodes.map((n) => cloneNodeWithNewIds(n)),
  };
}

export interface DbInstanceInfo {
  dbNumber: number; // 1, 2, 3... -> %DB1, %DB2
  dbName: string;   // e.g. T1, C1
  category: 'timer' | 'counter';
  type: TimerType | CounterType;
  blockName: string;
}

/** Collect all unique IEC Timer & Counter instances across all program blocks in order */
export function collectDbInstances(blocks: ProgramBlock[]): DbInstanceInfo[] {
  const seen = new Set<string>();
  const list: DbInstanceInfo[] = [];

  const walk = (nodes: LadNode[], blockName: string) => {
    for (const n of nodes) {
      if (n.kind === 'timer') {
        const name = n.dbName.trim();
        if (name && !seen.has(name.toLowerCase())) {
          seen.add(name.toLowerCase());
          list.push({
            dbNumber: list.length + 1,
            dbName: name,
            category: 'timer',
            type: n.type,
            blockName,
          });
        }
      } else if (n.kind === 'counter') {
        const name = n.dbName.trim();
        if (name && !seen.has(name.toLowerCase())) {
          seen.add(name.toLowerCase());
          list.push({
            dbNumber: list.length + 1,
            dbName: name,
            category: 'counter',
            type: n.type,
            blockName,
          });
        }
      } else if (n.kind === 'branch') {
        for (const b of n.branches) walk(b, blockName);
      }
    }
  };

  for (const blk of blocks) {
    for (const net of blk.networks) {
      walk(net.nodes, `${blk.name} [${blk.type === 'FC' ? `FC${blk.number}` : blk.type}]`);
    }
  }
  return list;
}

/** Generate next sequential unused name like T1, T2... or C1, C2... */
export function getNextDbName(blocks: ProgramBlock[], prefix: 'T' | 'C'): string {
  const existing = new Set(
    collectDbInstances(blocks).map((d) => d.dbName.toUpperCase())
  );
  let i = 1;
  while (existing.has(`${prefix}${i}`)) i++;
  return `${prefix}${i}`;
}

let idSeq = 1;
export function genId(prefix = 'n'): string {
  return `${prefix}_${Date.now().toString(36)}_${idSeq++}`;
}

/** Find a node by id inside a LadNode tree */
export function findNode(nodes: LadNode[], id: string): LadNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (n.kind === 'branch') {
      for (const b of n.branches) {
        const found = findNode(b, id);
        if (found) return found;
      }
    }
  }
  return null;
}

/** Update a node by id immutably */
export function updateNodeById(
  nodes: LadNode[],
  id: string,
  updater: (node: LadNode) => LadNode
): LadNode[] {
  return nodes.map((n) => {
    if (n.id === id) return updater(n);
    if (n.kind === 'branch') {
      return {
        ...n,
        branches: n.branches.map((b) => updateNodeById(b, id, updater)),
      };
    }
    return n;
  });
}

/** Insert a new node before or after targetId */
export function insertRelativeToNode(
  nodes: LadNode[],
  targetId: string,
  position: 'before' | 'after',
  newNode: LadNode
): { nodes: LadNode[]; inserted: boolean } {
  const result: LadNode[] = [];
  let inserted = false;
  for (const n of nodes) {
    if (n.id === targetId) {
      if (position === 'before') result.push(newNode, n);
      else result.push(n, newNode);
      inserted = true;
    } else if (n.kind === 'branch') {
      let branchInserted = false;
      const nextBranches = n.branches.map((b) => {
        if (branchInserted) return b;
        const r = insertRelativeToNode(b, targetId, position, newNode);
        if (r.inserted) branchInserted = true;
        return r.nodes;
      });
      if (branchInserted) inserted = true;
      result.push({ ...n, branches: nextBranches });
    } else {
      result.push(n);
    }
  }
  return { nodes: result, inserted };
}

/** Convenience wrapper: insert after targetId */
export function insertAfterNode(
  nodes: LadNode[],
  targetId: string,
  newNode: LadNode
): { nodes: LadNode[]; inserted: boolean } {
  return insertRelativeToNode(nodes, targetId, 'after', newNode);
}

/** Insert a new node into a specific branch slot (branchId + branchIndex) */
export function insertIntoBranch(
  nodes: LadNode[],
  branchId: string,
  branchIdx: number,
  newNode: LadNode
): LadNode[] {
  return nodes.map((n) => {
    if (n.id === branchId && n.kind === 'branch') {
      return {
        ...n,
        branches: n.branches.map((b, i) => (i === branchIdx ? [...b, newNode] : b)),
      };
    }
    if (n.kind === 'branch') {
      return {
        ...n,
        branches: n.branches.map((b) =>
          insertIntoBranch(b, branchId, branchIdx, newNode)
        ),
      };
    }
    return n;
  });
}

/** Wrap targetId in a parallel branch, or append a new branch if targetId is already a branch */
export function addParallelBranchToNode(
  nodes: LadNode[],
  targetId: string,
  branchInitialNode: LadNode
): { nodes: LadNode[]; changed: boolean } {
  let changed = false;
  const next = nodes.map((n): LadNode => {
    if (n.id === targetId) {
      changed = true;
      if (n.kind === 'branch') {
        return {
          ...n,
          branches: [...n.branches, [branchInitialNode]],
        };
      }
      return {
        id: genId('br'),
        kind: 'branch',
        branches: [[n], [branchInitialNode]],
      };
    }
    if (n.kind === 'branch') {
      const nextBranches = n.branches.map((b) => {
        const r = addParallelBranchToNode(b, targetId, branchInitialNode);
        if (r.changed) changed = true;
        return r.nodes;
      });
      return { ...n, branches: nextBranches };
    }
    return n;
  });
  return { nodes: next, changed };
}

/** Delete node by id, automatically unwrapping empty/single-branch parallel wrappers */
export function deleteNodeById(nodes: LadNode[], targetId: string): LadNode[] {
  const out: LadNode[] = [];
  for (const n of nodes) {
    if (n.id === targetId) continue;
    if (n.kind === 'branch') {
      const cleanedBranches = n.branches
        .map((b) => deleteNodeById(b, targetId))
        .filter((b) => b.length > 0);
      if (cleanedBranches.length === 0) {
        continue;
      } else if (cleanedBranches.length === 1) {
        out.push(...cleanedBranches[0]);
      } else {
        out.push({ ...n, branches: cleanedBranches });
      }
    } else {
      out.push(n);
    }
  }
  return out;
}

/** Check if targetId is inside subtree of node (prevents dropping a branch into itself) */
export function containsNodeId(node: LadNode, targetId: string): boolean {
  if (node.id === targetId) return true;
  if (node.kind === 'branch') {
    return node.branches.some((b) => b.some((c) => containsNodeId(c, targetId)));
  }
  return false;
}

/**
 * Find the sibling series array containing startNodeId, and return all node IDs
 * from startNodeId through the end of that same series array (valid close-branch targets).
 */
export function getCloseBranchTargets(
  nodes: LadNode[],
  startNodeId: string
): string[] {
  const idx = nodes.findIndex((n) => n.id === startNodeId);
  if (idx !== -1) {
    return nodes.slice(idx).map((n) => n.id);
  }
  for (const n of nodes) {
    if (n.kind === 'branch') {
      for (const b of n.branches) {
        const res = getCloseBranchTargets(b, startNodeId);
        if (res.length > 0) return res;
      }
    }
  }
  return [];
}

/**
 * Wrap a contiguous span [startNodeId .. endNodeId] in the same series list
 * into a ParallelBranchNode with a new lower branch containing branchInitialNode.
 * If startNodeId === endNodeId and it is already a BranchNode, appends a new branch to it.
 * If startNodeId is a BranchNode and endNodeId is downstream in the same series,
 * absorbs the downstream nodes into the BranchNode's first branch and appends/keeps parallel branches.
 */
export function wrapSpanInParallelBranch(
  nodes: LadNode[],
  startNodeId: string,
  endNodeId: string,
  branchInitialNode: LadNode
): { nodes: LadNode[]; changed: boolean } {
  const startIdx = nodes.findIndex((n) => n.id === startNodeId);
  const endIdx = nodes.findIndex((n) => n.id === endNodeId);

  if (startIdx !== -1 && endIdx !== -1 && endIdx >= startIdx) {
    const before = nodes.slice(0, startIdx);
    const span = nodes.slice(startIdx, endIdx + 1);
    const after = nodes.slice(endIdx + 1);

    let replacement: LadNode;
    if (span.length === 1 && span[0].kind === 'branch') {
      replacement = {
        ...span[0],
        branches: [...span[0].branches, [branchInitialNode]],
      };
    } else {
      replacement = {
        id: genId('br'),
        kind: 'branch',
        branches: [span, [branchInitialNode]],
      };
    }

    return {
      nodes: [...before, replacement, ...after],
      changed: true,
    };
  }

  let changed = false;
  const next = nodes.map((n): LadNode => {
    if (n.kind === 'branch') {
      const nextBranches = n.branches.map((b) => {
        if (changed) return b;
        const r = wrapSpanInParallelBranch(
          b,
          startNodeId,
          endNodeId,
          branchInitialNode
        );
        if (r.changed) changed = true;
        return r.nodes;
      });
      return { ...n, branches: nextBranches };
    }
    return n;
  });

  return { nodes: next, changed };
}

/**
 * Extend an existing BranchNode rightward to absorb downstream siblings up to endNodeId
 * into its top branch (like dragging the close-branch ↑ arrow right in TIA Portal).
 */
export function extendBranchRight(
  nodes: LadNode[],
  branchId: string,
  endNodeId: string
): { nodes: LadNode[]; changed: boolean } {
  const bIdx = nodes.findIndex((n) => n.id === branchId && n.kind === 'branch');
  const eIdx = nodes.findIndex((n) => n.id === endNodeId);

  if (bIdx !== -1 && eIdx > bIdx) {
    const br = nodes[bIdx];
    if (br.kind === 'branch') {
      const absorbed = nodes.slice(bIdx + 1, eIdx + 1);
      const updatedBranch: LadNode = {
        ...br,
        branches: br.branches.map((sub, i) =>
          i === 0 ? [...sub, ...absorbed] : sub
        ),
      };
      return {
        nodes: [
          ...nodes.slice(0, bIdx),
          updatedBranch,
          ...nodes.slice(eIdx + 1),
        ],
        changed: true,
      };
    }
  }

  let changed = false;
  const next = nodes.map((n): LadNode => {
    if (n.kind === 'branch') {
      const nextBranches = n.branches.map((b) => {
        if (changed) return b;
        const r = extendBranchRight(b, branchId, endNodeId);
        if (r.changed) changed = true;
        return r.nodes;
      });
      return { ...n, branches: nextBranches };
    }
    return n;
  });
  return { nodes: next, changed };
}
