import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowDownRight,
  ArrowUp,
  ArrowUpRight,
  MessageSquare,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { formatTimeMs, getOperandDisplay } from '../plc/address';
import {
  addParallelBranchToNode,
  cloneNetworkWithNewIds,
  cloneNodeWithNewIds,
  collectDbInstances,
  containsNodeId,
  deleteNodeById,
  extendBranchRight,
  findNode,
  genId,
  getCloseBranchTargets,
  getNextDbName,
  insertAfterNode,
  insertIntoBranch,
  insertRelativeToNode,
  updateNodeById,
  wrapSpanInParallelBranch,
} from '../plc/treeOps';
import {
  CoilType,
  CompareOp,
  ContactType,
  CounterType,
  LadNetwork,
  LadNode,
  PlcSnapshot,
  PlcTag,
  ProgramBlock,
  TimerType,
} from '../plc/types';
import { OperandComboBox } from './OperandComboBox';

type PaletteKind =
  | 'NO'
  | 'NC'
  | 'P'
  | 'N'
  | 'OUT'
  | 'SET'
  | 'RESET'
  | 'TON'
  | 'TOF'
  | 'TP'
  | 'CTU'
  | 'CTD'
  | 'CMP'
  | 'MOVE'
  | 'CALL';

type DragPayload =
  | { source: 'palette'; kind: PaletteKind }
  | { source: 'node'; networkId: string; nodeId: string };

type DropTarget =
  | { kind: 'before'; netId: string; targetNodeId: string }
  | { kind: 'after'; netId: string; targetNodeId: string }
  | { kind: 'parallel'; netId: string; targetNodeId: string }
  | { kind: 'branchEnd'; netId: string; branchId: string; branchIdx: number }
  | { kind: 'netEnd'; netId: string };

type BranchDrawState =
  | { mode: 'open'; netId: string; startNodeId: string; validEnds: string[] }
  | { mode: 'extend'; netId: string; branchId: string; validEnds: string[] };

interface LadEditorProps {
  block: ProgramBlock;
  allBlocks: ProgramBlock[];
  tags: PlcTag[];
  snapshot: PlcSnapshot;
  monitoring: boolean;
  selectedNetworkId: string | null;
  selectedNodeId: string | null;
  onSelect: (networkId: string, nodeId: string | null) => void;
  onChangeBlock: (updated: ProgramBlock) => void;
}

export const LadEditor: React.FC<LadEditorProps> = ({
  block,
  allBlocks,
  tags,
  snapshot,
  monitoring,
  selectedNetworkId,
  selectedNodeId,
  onSelect,
  onChangeBlock,
}) => {
  const [dragging, setDragging] = useState<DragPayload | null>(null);
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [branchDraw, setBranchDraw] = useState<BranchDrawState | null>(null);
  const [clipboard, setClipboard] = useState<
    | { kind: 'node'; node: LadNode }
    | { kind: 'network'; network: LadNetwork }
    | null
  >(null);
  const [shortcutToast, setShortcutToast] = useState<string | null>(null);
  const [openComments, setOpenComments] = useState<Record<string, boolean>>({});
  const toastTimerRef = useRef<number | null>(null);
  const networkCardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const scrollTargetNetRef = useRef<string | null>(null);

  const showToast = (msg: string) => {
    setShortcutToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setShortcutToast(null), 1600);
  };

  const requestScrollToNetwork = (netId: string) => {
    scrollTargetNetRef.current = netId;
  };

  useEffect(() => {
    const targetId = scrollTargetNetRef.current;
    if (!targetId) return;
    scrollTargetNetRef.current = null;
    const el = networkCardRefs.current[targetId];
    if (el) {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [block.networks, selectedNetworkId, selectedNodeId]);

  const isRunningMon = monitoring && snapshot.cpuMode === 'RUN';

  const activeNetId =
    selectedNetworkId && block.networks.some((n) => n.id === selectedNetworkId)
      ? selectedNetworkId
      : block.networks[0]?.id ?? null;

  const fcBlocks = allBlocks.filter((b) => b.type === 'FC' && b.id !== block.id);
  const dbInstances = React.useMemo(
    () => collectDbInstances(allBlocks),
    [allBlocks]
  );

  const getDbAddrLabel = (dbName: string): string => {
    const found = dbInstances.find(
      (d) => d.dbName.toLowerCase() === dbName.trim().toLowerCase()
    );
    return found ? `%DB${found.dbNumber}` : '%DB';
  };

  const createNodeFromPalette = (kind: PaletteKind): LadNode | null => {
    const defaultIn = tags[0]?.name || '%I136.0';
    const defaultOut =
      tags.find((t) => t.address.startsWith('%Q'))?.name || '%Q136.0';
    switch (kind) {
      case 'NO':
      case 'NC':
      case 'P':
      case 'N':
        return { id: genId('c'), kind: 'contact', type: kind, operand: defaultIn };
      case 'OUT':
      case 'SET':
      case 'RESET':
        return { id: genId('q'), kind: 'coil', type: kind, operand: defaultOut };
      case 'TON':
      case 'TOF':
      case 'TP':
        return {
          id: genId('tmr'),
          kind: 'timer',
          type: kind,
          dbName: getNextDbName(allBlocks, 'T'),
          pt: 'T#5s',
        };
      case 'CTU':
      case 'CTD':
        return {
          id: genId('cnt'),
          kind: 'counter',
          type: kind,
          dbName: getNextDbName(allBlocks, 'C'),
          pv: 5,
          resetOperand: '',
        };
      case 'CMP':
        return { id: genId('cmp'), kind: 'compare', op: '==', in1: 'C1.CV', in2: '3' };
      case 'MOVE':
        return { id: genId('mov'), kind: 'move', inVal: '0', outVal: '%MW10' };
      case 'CALL':
        if (fcBlocks.length === 0) return null;
        return { id: genId('call'), kind: 'call', blockId: fcBlocks[0].id };
    }
  };

  const updateNetwork = (netId: string, updater: (net: LadNetwork) => LadNetwork) => {
    onChangeBlock({
      ...block,
      networks: block.networks.map((n) => (n.id === netId ? updater(n) : n)),
    });
  };

  const addNetwork = (afterIdx?: number) => {
    const insertAt =
      afterIdx !== undefined ? afterIdx + 1 : block.networks.length;
    const newNet: LadNetwork = {
      id: genId('net'),
      title: '',
      comment: '',
      nodes: [],
    };
    const next = [
      ...block.networks.slice(0, insertAt),
      newNet,
      ...block.networks.slice(insertAt),
    ];
    onChangeBlock({ ...block, networks: next });
    requestScrollToNetwork(newNet.id);
    onSelect(newNet.id, null);
    setBranchDraw(null);
  };

  const deleteNetwork = (netId: string) => {
    const next = block.networks.filter((n) => n.id !== netId);
    onChangeBlock({ ...block, networks: next });
    onSelect(next[0]?.id ?? '', null);
    setBranchDraw(null);
  };

  const moveNetwork = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= block.networks.length) return;
    const arr = [...block.networks];
    [arr[idx], arr[target]] = [arr[target], arr[idx]];
    onChangeBlock({ ...block, networks: arr });
  };

  const insertElement = (kind: PaletteKind) => {
    setBranchDraw(null);
    const newNode = createNodeFromPalette(kind);
    if (!newNode) return;
    if (!activeNetId) {
      const newNet: LadNetwork = {
        id: genId('net'),
        title: '',
        comment: '',
        nodes: [newNode],
      };
      onChangeBlock({ ...block, networks: [newNet] });
      requestScrollToNetwork(newNet.id);
      onSelect(newNet.id, newNode.id);
      return;
    }
    updateNetwork(activeNetId, (net) => {
      if (selectedNodeId) {
        const res = insertAfterNode(net.nodes, selectedNodeId, newNode);
        if (res.inserted) return { ...net, nodes: res.nodes };
      }
      return { ...net, nodes: [...net.nodes, newNode] };
    });
    requestScrollToNetwork(activeNetId);
    onSelect(activeNetId, newNode.id);
  };

  // --- TIA Portal Open Branch (↘) & Close Branch (↗) ---
  const handleStartOpenBranch = () => {
    if (!activeNetId) return;
    const net = block.networks.find((n) => n.id === activeNetId);
    if (!net || net.nodes.length === 0) return;
    const startId = selectedNodeId || net.nodes[0].id;
    const validEnds = getCloseBranchTargets(net.nodes, startId);
    if (validEnds.length === 0) return;
    setBranchDraw({ mode: 'open', netId: activeNetId, startNodeId: startId, validEnds });
  };

  const handleStartExtendBranch = (netId: string, branchId: string) => {
    const net = block.networks.find((n) => n.id === netId);
    if (!net) return;
    const allTargets = getCloseBranchTargets(net.nodes, branchId);
    // Only downstream nodes after branchId
    const validEnds = allTargets.slice(1);
    if (validEnds.length === 0) return;
    setBranchDraw({ mode: 'extend', netId, branchId, validEnds });
  };

  const handleCloseBranchAt = (netId: string, endNodeId: string) => {
    if (!branchDraw || branchDraw.netId !== netId) return;

    if (branchDraw.mode === 'open') {
      const newContact = createNodeFromPalette('NO')!;
      updateNetwork(netId, (net) => {
        const res = wrapSpanInParallelBranch(
          net.nodes,
          branchDraw.startNodeId,
          endNodeId,
          newContact
        );
        return { ...net, nodes: res.nodes };
      });
      onSelect(netId, newContact.id);
    } else if (branchDraw.mode === 'extend') {
      updateNetwork(netId, (net) => {
        const res = extendBranchRight(net.nodes, branchDraw.branchId, endNodeId);
        return { ...net, nodes: res.nodes };
      });
      onSelect(netId, branchDraw.branchId);
    }
    setBranchDraw(null);
  };

  const handleDeleteSelected = () => {
    setBranchDraw(null);
    if (!activeNetId || !selectedNodeId) return;
    updateNetwork(activeNetId, (net) => ({
      ...net,
      nodes: deleteNodeById(net.nodes, selectedNodeId),
    }));
    onSelect(activeNetId, null);
  };

  // --- Drag & Drop Handlers ---
  const onPaletteDragStart = (e: React.DragEvent, kind: PaletteKind) => {
    setBranchDraw(null);
    const payload: DragPayload = { source: 'palette', kind };
    e.dataTransfer.setData('application/x-lad-drag', JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'copy';
    setDragging(payload);
  };

  const onNodeDragStart = (
    e: React.DragEvent,
    networkId: string,
    nodeId: string
  ) => {
    e.stopPropagation();
    setBranchDraw(null);
    const payload: DragPayload = { source: 'node', networkId, nodeId };
    e.dataTransfer.setData('application/x-lad-drag', JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'move';
    setDragging(payload);
  };

  const onDragEnd = () => {
    setDragging(null);
    setHoverKey(null);
  };

  const executeDrop = (e: React.DragEvent, target: DropTarget) => {
    e.preventDefault();
    e.stopPropagation();
    setHoverKey(null);

    let payload = dragging;
    if (!payload) {
      try {
        const raw = e.dataTransfer.getData('application/x-lad-drag');
        if (raw) payload = JSON.parse(raw) as DragPayload;
      } catch {
        // ignore
      }
    }
    setDragging(null);
    if (!payload) return;

    let nodeToInsert: LadNode | null = null;
    let nextNetworks = block.networks;

    if (payload.source === 'palette') {
      nodeToInsert = createNodeFromPalette(payload.kind);
      if (!nodeToInsert) return;
    } else {
      const srcNet = block.networks.find((n) => n.id === payload!.networkId);
      if (!srcNet) return;
      const found = findNode(srcNet.nodes, payload.nodeId);
      if (!found) return;

      if (
        (target.kind === 'before' ||
          target.kind === 'after' ||
          target.kind === 'parallel') &&
        containsNodeId(found, target.targetNodeId)
      ) {
        return;
      }
      if (target.kind === 'branchEnd' && containsNodeId(found, target.branchId)) {
        return;
      }

      nodeToInsert = structuredClone(found);
      nextNetworks = block.networks.map((n) =>
        n.id === payload!.networkId
          ? { ...n, nodes: deleteNodeById(n.nodes, payload!.nodeId) }
          : n
      );
    }

    const finalNode = nodeToInsert;
    nextNetworks = nextNetworks.map((net) => {
      if (net.id !== target.netId) return net;
      if (target.kind === 'before' || target.kind === 'after') {
        const res = insertRelativeToNode(
          net.nodes,
          target.targetNodeId,
          target.kind,
          finalNode
        );
        return {
          ...net,
          nodes: res.inserted ? res.nodes : [...net.nodes, finalNode],
        };
      }
      if (target.kind === 'parallel') {
        const res = addParallelBranchToNode(
          net.nodes,
          target.targetNodeId,
          finalNode
        );
        return { ...net, nodes: res.nodes };
      }
      if (target.kind === 'branchEnd') {
        return {
          ...net,
          nodes: insertIntoBranch(
            net.nodes,
            target.branchId,
            target.branchIdx,
            finalNode
          ),
        };
      }
      return { ...net, nodes: [...net.nodes, finalNode] };
    });

    onChangeBlock({ ...block, networks: nextNetworks });
    requestScrollToNetwork(target.netId);
    onSelect(target.netId, finalNode.id);
  };

  const renderDropSlot = (
    key: string,
    target: DropTarget,
    variant: 'inline' | 'parallel' = 'inline'
  ) => {
    if (!dragging) return null;
    const isOver = hoverKey === key;
    return (
      <div
        key={key}
        className={`lad-drop-slot ${
          variant === 'parallel' ? 'slot-parallel' : 'slot-inline'
        } ${isOver ? 'slot-over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (hoverKey !== key) setHoverKey(key);
        }}
        onDragLeave={(e) => {
          e.stopPropagation();
          if (hoverKey === key) setHoverKey(null);
        }}
        onDrop={(e) => executeDrop(e, target)}
      >
        {variant === 'parallel' ? '+ 并联' : ''}
      </div>
    );
  };

  const selectedNet = block.networks.find((n) => n.id === activeNetId) ?? null;
  const selectedNode =
    selectedNet && selectedNodeId ? findNode(selectedNet.nodes, selectedNodeId) : null;

  // Keyboard shortcuts: Delete (delete node), Ctrl+C / Ctrl+V (copy/paste node or network), Escape (cancel branch)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'Escape' && branchDraw) {
        setBranchDraw(null);
        return;
      }

      if (e.key === 'Delete') {
        if (activeNetId && selectedNodeId) {
          e.preventDefault();
          handleDeleteSelected();
          showToast('已删除选中元件');
        }
        return;
      }

      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === 'c') {
          if (selectedNode) {
            e.preventDefault();
            setClipboard({ kind: 'node', node: structuredClone(selectedNode) });
            showToast(
              selectedNode.kind === 'branch'
                ? '已复制并联分支 (Ctrl+V 粘贴)'
                : `已复制元件 ${selectedNode.kind.toUpperCase()} (Ctrl+V 粘贴)`
            );
          } else if (selectedNet) {
            e.preventDefault();
            setClipboard({ kind: 'network', network: structuredClone(selectedNet) });
            showToast(`已复制整段「${selectedNet.title || '程序段'}」(Ctrl+V 粘贴)`);
          }
        } else if (k === 'v' && clipboard) {
          e.preventDefault();
          if (clipboard.kind === 'node') {
            const cloned = cloneNodeWithNewIds(clipboard.node);
            if (!activeNetId) {
              const newNet: LadNetwork = {
                id: genId('net'),
                title: '',
                comment: '',
                nodes: [cloned],
              };
              onChangeBlock({ ...block, networks: [newNet] });
              requestScrollToNetwork(newNet.id);
              onSelect(newNet.id, cloned.id);
            } else {
              updateNetwork(activeNetId, (net) => {
                if (selectedNodeId) {
                  const res = insertAfterNode(net.nodes, selectedNodeId, cloned);
                  if (res.inserted) return { ...net, nodes: res.nodes };
                }
                return { ...net, nodes: [...net.nodes, cloned] };
              });
              requestScrollToNetwork(activeNetId);
              onSelect(activeNetId, cloned.id);
            }
            showToast('已粘贴元件');
          } else if (clipboard.kind === 'network') {
            const clonedNet = cloneNetworkWithNewIds(clipboard.network);
            const curIdx = block.networks.findIndex((n) => n.id === activeNetId);
            const insertAt = curIdx !== -1 ? curIdx + 1 : block.networks.length;
            const next = [
              ...block.networks.slice(0, insertAt),
              clonedNet,
              ...block.networks.slice(insertAt),
            ];
            onChangeBlock({ ...block, networks: next });
            requestScrollToNetwork(clonedNet.id);
            onSelect(clonedNet.id, null);
            showToast('已在下方粘贴新程序段');
          }
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeNetId, selectedNodeId, selectedNode, selectedNet, clipboard, branchDraw, block]);

  const wireClass = (active: boolean) =>
    isRunningMon
      ? active
        ? 'lad-wire lad-wire-on'
        : 'lad-wire lad-wire-off'
      : 'lad-wire';

  const renderSeries = (nodes: LadNode[], netId: string, scopeKey: string) => {
    return (
      <>
        {nodes.map((node, idx) => {
          const isOpenStart =
            branchDraw?.mode === 'open' &&
            branchDraw.netId === netId &&
            branchDraw.startNodeId === node.id;
          const isValidClose =
            branchDraw &&
            branchDraw.netId === netId &&
            branchDraw.validEnds.includes(node.id);

          return (
            <React.Fragment key={node.id}>
              {isOpenStart && (
                <div className="branch-arrow-marker marker-open" title="分支起点">
                  <ArrowDownRight size={14} />
                  <span>起点</span>
                </div>
              )}
              {idx === 0 &&
                renderDropSlot(`before-${scopeKey}-${node.id}`, {
                  kind: 'before',
                  netId,
                  targetNodeId: node.id,
                })}
              {renderNode(node, netId)}
              {isValidClose && (
                <button
                  type="button"
                  className="branch-arrow-marker marker-close"
                  title="点击此处合拢并联分支"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCloseBranchAt(netId, node.id);
                  }}
                >
                  <ArrowUpRight size={14} />
                  <span>合拢</span>
                </button>
              )}
              {renderDropSlot(`after-${scopeKey}-${node.id}`, {
                kind: 'after',
                netId,
                targetNodeId: node.id,
              })}
            </React.Fragment>
          );
        })}
      </>
    );
  };

  const renderNode = (node: LadNode, netId: string): React.ReactNode => {
    const st = snapshot.nodeStates[node.id];
    const isSel = selectedNodeId === node.id && activeNetId === netId;
    const pIn = !!st?.powerIn;
    const pOut = !!st?.powerOut;

    if (node.kind === 'branch') {
      const net = block.networks.find((n) => n.id === netId);
      const canExtendRight =
        net ? getCloseBranchTargets(net.nodes, node.id).length > 1 : false;

      return (
        <div
          key={node.id}
          className={`lad-branch-wrap ${isSel ? 'lad-selected-branch' : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            onSelect(netId, node.id);
          }}
        >
          <div className={`${wireClass(pIn)} lad-stub-wire`} style={{ width: 14 }} />
          <div
            className={`lad-branch-rows ${
              isRunningMon ? (pIn ? 'rail-in-on' : 'rail-in-off') : ''
            } ${isRunningMon ? (pOut ? 'rail-out-on' : 'rail-out-off') : ''}`}
          >
            {node.branches.map((subChain, bIdx) => (
              <div key={bIdx} className="lad-branch-row">
                <div className={`${wireClass(pIn)} lad-stub-wire`} style={{ width: 10 }} />
                {renderSeries(subChain, netId, `${node.id}-b${bIdx}`)}
                {!dragging && (
                  <button
                    type="button"
                    className="lad-mini-add"
                    title="在此支路末尾添加常开触点"
                    onClick={(e) => {
                      e.stopPropagation();
                      const nc = createNodeFromPalette('NO')!;
                      updateNetwork(netId, (netObj) => ({
                        ...netObj,
                        nodes: insertIntoBranch(netObj.nodes, node.id, bIdx, nc),
                      }));
                      onSelect(netId, nc.id);
                    }}
                  >
                    +
                  </button>
                )}
                <div className={`lad-branch-fill ${wireClass(pOut)} lad-stub-wire`} />
              </div>
            ))}
            {renderDropSlot(
              `par-${node.id}`,
              { kind: 'parallel', netId, targetNodeId: node.id },
              'parallel'
            )}
          </div>
          <div className={`${wireClass(pOut)} lad-stub-wire`} style={{ width: 14 }} />
          {canExtendRight && !dragging && !branchDraw && (
            <button
              type="button"
              className="branch-extend-btn"
              title="向右扩大分支（点击后选择右侧元件合拢）"
              onClick={(e) => {
                e.stopPropagation();
                handleStartExtendBranch(netId, node.id);
              }}
            >
              <ArrowUpRight size={13} />
            </button>
          )}
        </div>
      );
    }

    const wrapDraggable = (inner: React.ReactNode, extraClass = '') => (
      <div
        key={node.id}
        draggable
        onDragStart={(e) => onNodeDragStart(e, netId, node.id)}
        onDragEnd={onDragEnd}
        className={`lad-elem ${extraClass} ${isSel ? 'selected' : ''}`}
        onClick={(e) => {
          e.stopPropagation();
          onSelect(netId, node.id);
        }}
      >
        {inner}
        {renderDropSlot(
          `par-${node.id}`,
          { kind: 'parallel', netId, targetNodeId: node.id },
          'parallel'
        )}
      </div>
    );

    if (node.kind === 'contact') {
      const disp = getOperandDisplay(node.operand, tags);
      const symText =
        node.type === 'NO'
          ? ''
          : node.type === 'NC'
          ? '/'
          : node.type === 'P'
          ? 'P'
          : 'N';
      return wrapDraggable(
        <>
          <div className="lad-elem-header">
            <span className="lad-addr">{disp.address}</span>
            {disp.symbol && <span className="lad-sym">{disp.symbol}</span>}
          </div>
          <div className="lad-elem-body">
            <div className={wireClass(pIn)} style={{ width: 16 }} />
            <div
              className={`lad-contact-glyph ${
                isRunningMon ? (pOut ? 'glyph-on' : 'glyph-off') : ''
              }`}
            >
              <span className="contact-bar" />
              <span className="contact-mid">{symText}</span>
              <span className="contact-bar" />
            </div>
            <div className={wireClass(pOut)} style={{ width: 16 }} />
          </div>
        </>
      );
    }

    if (node.kind === 'coil') {
      const disp = getOperandDisplay(node.operand, tags);
      const mid =
        node.type === 'OUT'
          ? ''
          : node.type === 'OUT_NOT'
          ? '/'
          : node.type === 'SET'
          ? 'S'
          : 'R';
      const activeCoil = isRunningMon && !!st?.operandValue;
      return wrapDraggable(
        <>
          <div className="lad-elem-header">
            <span className="lad-addr">{disp.address}</span>
            {disp.symbol && <span className="lad-sym">{disp.symbol}</span>}
          </div>
          <div className="lad-elem-body">
            <div className={wireClass(pIn)} style={{ width: 18 }} />
            <div
              className={`lad-coil-glyph ${
                isRunningMon ? (activeCoil ? 'glyph-on' : 'glyph-off') : ''
              }`}
            >
              <span className="coil-paren">(</span>
              <span className="coil-mid">{mid}</span>
              <span className="coil-paren">)</span>
            </div>
            <div className={wireClass(pOut)} style={{ width: 18 }} />
          </div>
        </>
      );
    }

    if (node.kind === 'timer') {
      const rt = snapshot.timers[node.dbName];
      const etStr = rt ? formatTimeMs(rt.etMs) : 'T#0ms';
      return wrapDraggable(
        <>
          <div className="lad-elem-header lad-fb-header">
            <span className="lad-addr">{getDbAddrLabel(node.dbName)} "{node.dbName}"</span>
          </div>
          <div className="lad-box-row">
            <div className={`${wireClass(pIn)} lad-fb-pin-wire`} style={{ width: 14 }} />
            <div
              className={`lad-fb-box ${
                isRunningMon ? (pOut ? 'fb-on' : 'fb-off') : ''
              }`}
            >
              <div className="lad-fb-title">
                {node.type} <span className="lad-fb-sub">Time</span>
              </div>
              <div className="lad-fb-pins">
                <div className="lad-fb-pin-row lad-pin-main">
                  <span>IN</span>
                  <span>Q</span>
                </div>
                <div className="lad-fb-pin-row">
                  <span className="pin-val">{node.pt}</span>
                  <span className={`pin-et ${isRunningMon && rt?.running ? 'et-live' : ''}`}>
                    {isRunningMon ? etStr : node.etOperand || '...'}
                  </span>
                </div>
              </div>
            </div>
            <div className={`${wireClass(pOut)} lad-fb-pin-wire`} style={{ width: 14 }} />
          </div>
        </>,
        'lad-box-elem'
      );
    }

    if (node.kind === 'counter') {
      const rt = snapshot.counters[node.dbName];
      const cvVal = rt ? rt.cv : 0;
      const pinTop = node.type === 'CTU' ? 'CU' : 'CD';
      const pinReset = node.type === 'CTU' ? 'R' : 'LD';
      return wrapDraggable(
        <>
          <div className="lad-elem-header lad-fb-header">
            <span className="lad-addr">{getDbAddrLabel(node.dbName)} "{node.dbName}"</span>
          </div>
          <div className="lad-box-row">
            <div className={`${wireClass(pIn)} lad-fb-pin-wire`} style={{ width: 14 }} />
            <div
              className={`lad-fb-box ${
                isRunningMon ? (pOut ? 'fb-on' : 'fb-off') : ''
              }`}
            >
              <div className="lad-fb-title">
                {node.type} <span className="lad-fb-sub">Int</span>
              </div>
              <div className="lad-fb-pins">
                <div className="lad-fb-pin-row lad-pin-main">
                  <span>{pinTop}</span>
                  <span>Q</span>
                </div>
                <div className="lad-fb-pin-row">
                  <span className="pin-val">
                    {pinReset}: {node.resetOperand || '0'}
                  </span>
                  <span className="pin-et">
                    CV: {isRunningMon ? cvVal : node.cvOperand || '0'}
                  </span>
                </div>
                <div className="lad-fb-pin-row">
                  <span className="pin-val">PV: {node.pv}</span>
                  <span />
                </div>
              </div>
            </div>
            <div className={`${wireClass(pOut)} lad-fb-pin-wire`} style={{ width: 14 }} />
          </div>
        </>,
        'lad-box-elem'
      );
    }

    if (node.kind === 'compare') {
      return wrapDraggable(
        <>
          <div className="lad-elem-header">
            <span className="lad-addr">CMP</span>
            <span className="lad-sym">{node.in1} {node.op} {node.in2}</span>
          </div>
          <div className="lad-elem-body">
            <div className={wireClass(pIn)} style={{ width: 14 }} />
            <div
              className={`lad-cmp-box ${
                isRunningMon ? (pOut ? 'fb-on' : 'fb-off') : ''
              }`}
            >
              <span className="cmp-op">{node.op}</span>
            </div>
            <div className={wireClass(pOut)} style={{ width: 14 }} />
          </div>
        </>
      );
    }

    if (node.kind === 'move') {
      return wrapDraggable(
        <>
          <div className="lad-elem-header lad-fb-header">
            <span className="lad-addr">MOVE</span>
          </div>
          <div className="lad-box-row">
            <div className={`${wireClass(pIn)} lad-fb-pin-wire`} style={{ width: 14 }} />
            <div
              className={`lad-fb-box ${
                isRunningMon ? (pOut ? 'fb-on' : 'fb-off') : ''
              }`}
            >
              <div className="lad-fb-title">MOVE</div>
              <div className="lad-fb-pins">
                <div className="lad-fb-pin-row lad-pin-main">
                  <span className="pin-val">{node.inVal}</span>
                  <span>→</span>
                  <span className="pin-et">{node.outVal}</span>
                </div>
              </div>
            </div>
            <div className={`${wireClass(pOut)} lad-fb-pin-wire`} style={{ width: 14 }} />
          </div>
        </>,
        'lad-box-elem'
      );
    }

    if (node.kind === 'call') {
      const target = allBlocks.find((b) => b.id === node.blockId);
      return wrapDraggable(
        <>
          <div className="lad-elem-header lad-fb-header">
            <span className="lad-addr">CALL</span>
          </div>
          <div className="lad-box-row">
            <div className={`${wireClass(pIn)} lad-fb-pin-wire`} style={{ width: 14 }} />
            <div
              className={`lad-fb-box ${
                isRunningMon ? (pOut ? 'fb-on' : 'fb-off') : ''
              }`}
            >
              <div className="lad-fb-title">
                {target ? `${target.name} [FC${target.number}]` : 'FC?'}
              </div>
              <div className="lad-fb-pins">
                <div className="lad-fb-pin-row lad-pin-main">
                  <span>EN</span>
                  <span>ENO</span>
                </div>
              </div>
            </div>
            <div className={`${wireClass(pOut)} lad-fb-pin-wire`} style={{ width: 14 }} />
          </div>
        </>,
        'lad-box-elem'
      );
    }

    return null;
  };

  const favBtn = (kind: PaletteKind, label: string, title: string) => (
    <button
      key={kind}
      type="button"
      draggable
      onDragStart={(e) => onPaletteDragStart(e, kind)}
      onDragEnd={onDragEnd}
      onClick={() => insertElement(kind)}
      title={`${title}（可点击添加，或直接拖入下方梯形图）`}
    >
      {label}
    </button>
  );

  return (
    <div className="lad-workspace">
      {/* TIA Portal Favorites Instruction Bar (Click OR Drag!) */}
      <div className="tia-favorites-bar">
        <span className="fav-group-label" title="点击添加，或直接拖拽到下方绿点处">
          指令:
        </span>
        {favBtn('NO', '--| |--', '常开触点')}
        {favBtn('NC', '--|/|--', '常闭触点')}
        {favBtn('P', '--|P|--', '上升沿检测')}
        {favBtn('N', '--|N|--', '下降沿检测')}
        {favBtn('OUT', '--( )--', '赋值线圈')}
        {favBtn('SET', '--(S)--', '置位线圈')}
        {favBtn('RESET', '--(R)--', '复位线圈')}

        <span className="fav-sep" />
        <button
          type="button"
          className={`fav-branch-btn ${branchDraw?.mode === 'open' ? 'branch-btn-active' : ''}`}
          disabled={!selectedNet || selectedNet.nodes.length === 0}
          onClick={handleStartOpenBranch}
          title="TIA Portal 风格：从选中元件开始打开分支，再点击右侧任意「↗ 合拢」箭头即可跨多元件建大分支"
        >
          <ArrowDownRight size={14} /> 打开分支
        </button>
        {branchDraw && (
          <button
            type="button"
            className="fav-cancel-branch-btn"
            onClick={() => setBranchDraw(null)}
            title="取消当前分支合拢操作"
          >
            <X size={13} /> 取消合拢
          </button>
        )}

        <span className="fav-sep" />
        {favBtn('TON', 'TON', '接通延时定时器')}
        {favBtn('TOF', 'TOF', '关断延时定时器')}
        {favBtn('TP', 'TP', '脉冲定时器')}
        {favBtn('CTU', 'CTU', '加计数器')}
        {favBtn('CTD', 'CTD', '减计数器')}

        <span className="fav-sep" />
        {favBtn('CMP', 'CMP', '比较指令')}
        {favBtn('MOVE', 'MOVE', '传送指令')}
        {fcBlocks.length > 0 && favBtn('CALL', 'CALL FC', '调用功能块 FC')}

        <span className="fav-sep" />
        <button
          type="button"
          className="fav-add-net-btn"
          onClick={() => addNetwork()}
          title="在末尾新建程序段"
        >
          <Plus size={13} /> 新建程序段
        </button>
        <button
          type="button"
          className="fav-danger-btn"
          disabled={!selectedNodeId}
          onClick={handleDeleteSelected}
          title="删除选中元件"
        >
          <Trash2 size={13} /> 删除元件
        </button>
      </div>

      {branchDraw && (
        <div className="branch-guide-banner">
          <ArrowUpRight size={15} />
          <span>
            {branchDraw.mode === 'open'
              ? '已打开分支起点（↘）：请点击梯形图右侧任意绿色的「↗ 合拢」箭头，将整段元件包入大并联分支！'
              : '正在扩大已有分支：请点击右侧任意绿色的「↗ 合拢」箭头，将中间元件并入大分支！'}
          </span>
          <button type="button" onClick={() => setBranchDraw(null)}>
            取消
          </button>
        </div>
      )}

      {/* Networks Scroll Area */}
      <div className="lad-networks-scroll">
        <div className="lad-block-banner">
          <span>
            程序块：<strong>{block.name} [{block.type === 'FC' ? `FC${block.number}` : block.type}]</strong>
            {block.type === 'OB100' ? (
              <em className="banner-hint"> — 启动组织块：仅在 CPU 从 STOP 切换到 RUN 时执行一次</em>
            ) : (
              <em className="banner-hint"> — 选中元件点「↘ 打开分支」再点「↗ 合拢」可跨多元件建大分支；支持直接拖拽元件</em>
            )}
          </span>
          <button type="button" className="tia-btn-sm" onClick={() => addNetwork()}>
            <Plus size={14} /> 添加程序段
          </button>
        </div>

        {block.networks.length === 0 && (
          <div className="lad-empty-state">
            当前程序块暂无程序段。点击右上角「添加程序段」开始编写梯形图。
          </div>
        )}

        {block.networks.map((net, idx) => {
          const isNetSelected = net.id === activeNetId;
          const emptyDropKey = `empty-${net.id}`;
          return (
            <div
              key={net.id}
              ref={(el) => {
                networkCardRefs.current[net.id] = el;
              }}
              className={`lad-network-card ${isNetSelected ? 'net-active' : ''}`}
              onClick={() => onSelect(net.id, null)}
            >
              <div className="lad-network-header">
                <span className="net-badge">程序段 {idx + 1}</span>
                <input
                  className="net-title-input"
                  value={net.title}
                  placeholder=""
                  onChange={(e) =>
                    updateNetwork(net.id, (n) => ({ ...n, title: e.target.value }))
                  }
                  onClick={(e) => e.stopPropagation()}
                />
                <div className="net-actions">
                  <button
                    type="button"
                    title="显示/隐藏程序段注释"
                    onClick={(e) => {
                      e.stopPropagation();
                      setOpenComments((prev) => ({ ...prev, [net.id]: !prev[net.id] }));
                    }}
                  >
                    <MessageSquare size={12} />
                  </button>
                  <button
                    type="button"
                    title="在此程序段下方插入新程序段"
                    onClick={(e) => {
                      e.stopPropagation();
                      addNetwork(idx);
                    }}
                  >
                    <Plus size={13} />
                  </button>
                  <button
                    type="button"
                    title="上移"
                    disabled={idx === 0}
                    onClick={(e) => {
                      e.stopPropagation();
                      moveNetwork(idx, -1);
                    }}
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button
                    type="button"
                    title="下移"
                    disabled={idx === block.networks.length - 1}
                    onClick={(e) => {
                      e.stopPropagation();
                      moveNetwork(idx, 1);
                    }}
                  >
                    <ArrowDown size={13} />
                  </button>
                  <button
                    type="button"
                    title="删除程序段"
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteNetwork(net.id);
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>

              {(net.comment || openComments[net.id]) && (
                <input
                  className="net-comment-input"
                  value={net.comment}
                  placeholder="输入注释..."
                  onChange={(e) =>
                    updateNetwork(net.id, (n) => ({ ...n, comment: e.target.value }))
                  }
                  onClick={(e) => e.stopPropagation()}
                />
              )}

              <div className="lad-rung-canvas">
                <div
                  className={`lad-left-rail ${
                    isRunningMon ? 'rail-energized' : ''
                  }`}
                />
                <div className="lad-rung-items">
                  {net.nodes.length === 0 ? (
                    <div
                      className={`lad-rung-empty-drop ${
                        dragging ? 'drop-active' : ''
                      } ${hoverKey === emptyDropKey ? 'slot-over' : ''}`}
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (hoverKey !== emptyDropKey) setHoverKey(emptyDropKey);
                      }}
                      onDragLeave={() => {
                        if (hoverKey === emptyDropKey) setHoverKey(null);
                      }}
                      onDrop={(e) => executeDrop(e, { kind: 'netEnd', netId: net.id })}
                    >
                      {dragging
                        ? '松开鼠标放置到此程序段'
                        : '拖动上方元件到此处，或选中后点击工具栏插入'}
                    </div>
                  ) : (
                    renderSeries(net.nodes, net.id, `root-${net.id}`)
                  )}
                  <div className="lad-tail-wire" />
                </div>
              </div>
            </div>
          );
        })}

        <button
          type="button"
          className="lad-bottom-add-net"
          onClick={() => addNetwork()}
        >
          <Plus size={15} /> 添加新程序段（程序段 {block.networks.length + 1}）
        </button>
      </div>

      {/* Bottom Property Inspector (fixed min-height so canvas never jumps!) */}
      <div className="lad-inspector">
        {selectedNode && activeNetId ? (
          <>
            <div className="inspector-title">
              元件属性 — <strong>{selectedNode.kind.toUpperCase()}</strong>
            </div>

            <div className="inspector-fields">
            {selectedNode.kind === 'contact' && (
              <>
                <label>
                  类型
                  <select
                    value={selectedNode.type}
                    onChange={(e) =>
                      updateNetwork(activeNetId, (net) => ({
                        ...net,
                        nodes: updateNodeById(net.nodes, selectedNode.id, (n) =>
                          n.kind === 'contact'
                            ? { ...n, type: e.target.value as ContactType }
                            : n
                        ),
                      }))
                    }
                  >
                    <option value="NO">常开 --| |--</option>
                    <option value="NC">常闭 --|/|--</option>
                    <option value="P">上升沿 --|P|--</option>
                    <option value="N">下降沿 --|N|--</option>
                  </select>
                </label>
                <div className="inspector-field-group">
                  <span className="field-label">操作数（变量名 / %I / %Q / %M / T1.Q）</span>
                  <OperandComboBox
                    value={selectedNode.operand}
                    tags={tags}
                    dbInstances={dbInstances}
                    snapshot={snapshot}
                    placeholder="选择变量或输入地址..."
                    onChange={(val) =>
                      updateNetwork(activeNetId, (net) => ({
                        ...net,
                        nodes: updateNodeById(net.nodes, selectedNode.id, (n) =>
                          n.kind === 'contact' ? { ...n, operand: val } : n
                        ),
                      }))
                    }
                  />
                </div>
              </>
            )}

            {selectedNode.kind === 'coil' && (
              <>
                <label>
                  类型
                  <select
                    value={selectedNode.type}
                    onChange={(e) =>
                      updateNetwork(activeNetId, (net) => ({
                        ...net,
                        nodes: updateNodeById(net.nodes, selectedNode.id, (n) =>
                          n.kind === 'coil'
                            ? { ...n, type: e.target.value as CoilType }
                            : n
                        ),
                      }))
                    }
                  >
                    <option value="OUT">赋值 --( )--</option>
                    <option value="OUT_NOT">取反 --(/ )--</option>
                    <option value="SET">置位 --(S)--</option>
                    <option value="RESET">复位 --(R)--</option>
                  </select>
                </label>
                <div className="inspector-field-group">
                  <span className="field-label">操作数（变量名 / %Q / %M）</span>
                  <OperandComboBox
                    value={selectedNode.operand}
                    tags={tags}
                    dbInstances={dbInstances}
                    snapshot={snapshot}
                    placeholder="选择输出或内部位..."
                    onChange={(val) =>
                      updateNetwork(activeNetId, (net) => ({
                        ...net,
                        nodes: updateNodeById(net.nodes, selectedNode.id, (n) =>
                          n.kind === 'coil' ? { ...n, operand: val } : n
                        ),
                      }))
                    }
                  />
                </div>
              </>
            )}

            {selectedNode.kind === 'timer' && (
              <>
                <label>
                  定时器类型
                  <select
                    value={selectedNode.type}
                    onChange={(e) =>
                      updateNetwork(activeNetId, (net) => ({
                        ...net,
                        nodes: updateNodeById(net.nodes, selectedNode.id, (n) =>
                          n.kind === 'timer'
                            ? { ...n, type: e.target.value as TimerType }
                            : n
                        ),
                      }))
                    }
                  >
                    <option value="TON">TON 接通延时</option>
                    <option value="TOF">TOF 关断延时</option>
                    <option value="TP">TP 脉冲</option>
                  </select>
                </label>
                <label>
                  背景名称 (如 T1，引用输出写 T1.Q)
                  <input
                    value={selectedNode.dbName}
                    onChange={(e) =>
                      updateNetwork(activeNetId, (net) => ({
                        ...net,
                        nodes: updateNodeById(net.nodes, selectedNode.id, (n) =>
                          n.kind === 'timer' ? { ...n, dbName: e.target.value } : n
                        ),
                      }))
                    }
                  />
                </label>
                <label>
                  预设时间 PT (如 T#10s, T#500ms)
                  <input
                    value={selectedNode.pt}
                    onChange={(e) =>
                      updateNetwork(activeNetId, (net) => ({
                        ...net,
                        nodes: updateNodeById(net.nodes, selectedNode.id, (n) =>
                          n.kind === 'timer' ? { ...n, pt: e.target.value } : n
                        ),
                      }))
                    }
                  />
                </label>
              </>
            )}

            {selectedNode.kind === 'counter' && (
              <>
                <label>
                  计数器类型
                  <select
                    value={selectedNode.type}
                    onChange={(e) =>
                      updateNetwork(activeNetId, (net) => ({
                        ...net,
                        nodes: updateNodeById(net.nodes, selectedNode.id, (n) =>
                          n.kind === 'counter'
                            ? { ...n, type: e.target.value as CounterType }
                            : n
                        ),
                      }))
                    }
                  >
                    <option value="CTU">CTU 加计数器</option>
                    <option value="CTD">CTD 减计数器</option>
                  </select>
                </label>
                <label>
                  背景名称 (如 C1，引用写 C1.Q / C1.CV)
                  <input
                    value={selectedNode.dbName}
                    onChange={(e) =>
                      updateNetwork(activeNetId, (net) => ({
                        ...net,
                        nodes: updateNodeById(net.nodes, selectedNode.id, (n) =>
                          n.kind === 'counter' ? { ...n, dbName: e.target.value } : n
                        ),
                      }))
                    }
                  />
                </label>
                <label>
                  预设值 PV
                  <input
                    type="number"
                    value={selectedNode.pv}
                    onChange={(e) =>
                      updateNetwork(activeNetId, (net) => ({
                        ...net,
                        nodes: updateNodeById(net.nodes, selectedNode.id, (n) =>
                          n.kind === 'counter'
                            ? { ...n, pv: parseInt(e.target.value || '0', 10) }
                            : n
                        ),
                      }))
                    }
                  />
                </label>
                <div className="inspector-field-group">
                  <span className="field-label">
                    {selectedNode.type === 'CTU' ? '复位端 R' : '装载端 LD'}
                  </span>
                  <OperandComboBox
                    value={selectedNode.resetOperand}
                    tags={tags}
                    dbInstances={dbInstances}
                    snapshot={snapshot}
                    placeholder="选择复位信号..."
                    onChange={(val) =>
                      updateNetwork(activeNetId, (net) => ({
                        ...net,
                        nodes: updateNodeById(net.nodes, selectedNode.id, (n) =>
                          n.kind === 'counter' ? { ...n, resetOperand: val } : n
                        ),
                      }))
                    }
                  />
                </div>
              </>
            )}

            {selectedNode.kind === 'compare' && (
              <>
                <div className="inspector-field-group">
                  <span className="field-label">IN1 (如 C1.CV / %MW10)</span>
                  <OperandComboBox
                    value={selectedNode.in1}
                    tags={tags}
                    dbInstances={dbInstances}
                    snapshot={snapshot}
                    onChange={(val) =>
                      updateNetwork(activeNetId, (net) => ({
                        ...net,
                        nodes: updateNodeById(net.nodes, selectedNode.id, (n) =>
                          n.kind === 'compare' ? { ...n, in1: val } : n
                        ),
                      }))
                    }
                  />
                </div>
                <label>
                  比较符
                  <select
                    value={selectedNode.op}
                    onChange={(e) =>
                      updateNetwork(activeNetId, (net) => ({
                        ...net,
                        nodes: updateNodeById(net.nodes, selectedNode.id, (n) =>
                          n.kind === 'compare'
                            ? { ...n, op: e.target.value as CompareOp }
                            : n
                        ),
                      }))
                    }
                  >
                    <option value="==">==</option>
                    <option value="!=">!=</option>
                    <option value=">">&gt;</option>
                    <option value=">=">&gt;=</option>
                    <option value="<">&lt;</option>
                    <option value="<=">&lt;=</option>
                  </select>
                </label>
                <label>
                  IN2 (整数或变量)
                  <input
                    value={selectedNode.in2}
                    onChange={(e) =>
                      updateNetwork(activeNetId, (net) => ({
                        ...net,
                        nodes: updateNodeById(net.nodes, selectedNode.id, (n) =>
                          n.kind === 'compare' ? { ...n, in2: e.target.value } : n
                        ),
                      }))
                    }
                  />
                </label>
              </>
            )}

            {selectedNode.kind === 'move' && (
              <>
                <label>
                  IN (源值或变量)
                  <input
                    value={selectedNode.inVal}
                    onChange={(e) =>
                      updateNetwork(activeNetId, (net) => ({
                        ...net,
                        nodes: updateNodeById(net.nodes, selectedNode.id, (n) =>
                          n.kind === 'move' ? { ...n, inVal: e.target.value } : n
                        ),
                      }))
                    }
                  />
                </label>
                <div className="inspector-field-group">
                  <span className="field-label">OUT (目标如 %MW10)</span>
                  <OperandComboBox
                    value={selectedNode.outVal}
                    tags={tags}
                    dbInstances={dbInstances}
                    snapshot={snapshot}
                    onChange={(val) =>
                      updateNetwork(activeNetId, (net) => ({
                        ...net,
                        nodes: updateNodeById(net.nodes, selectedNode.id, (n) =>
                          n.kind === 'move' ? { ...n, outVal: val } : n
                        ),
                      }))
                    }
                  />
                </div>
              </>
            )}

            {selectedNode.kind === 'call' && (
              <label>
                调用功能块 (FC)
                <select
                  value={selectedNode.blockId}
                  onChange={(e) =>
                    updateNetwork(activeNetId, (net) => ({
                      ...net,
                      nodes: updateNodeById(net.nodes, selectedNode.id, (n) =>
                        n.kind === 'call' ? { ...n, blockId: e.target.value } : n
                      ),
                    }))
                  }
                >
                  {fcBlocks.map((fc) => (
                    <option key={fc.id} value={fc.id}>
                      {fc.name} [FC{fc.number}]
                    </option>
                  ))}
                </select>
              </label>
            )}

            {selectedNode.kind === 'branch' && (
              <div className="inspector-note">
                已选中并联分支组（共 {selectedNode.branches.length} 条支路）。点上方「↘ 打开分支」再点自身「↗ 合拢」可新增一条支路；点分支右侧的「↗」小箭头可将右侧串联元件并入该大分支。
              </div>
            )}
            </div>
          </>
        ) : (
          <div className="inspector-empty">
            未选中元件 — 点击元件编辑属性，支持快捷键：<strong>Delete</strong> 删除、<strong>Ctrl+C / Ctrl+V</strong> 复制粘贴元件或整段程序段、<strong>Ctrl+Z / Ctrl+Y</strong> 撤销前进。
          </div>
        )}
        {shortcutToast && <div className="shortcut-toast">{shortcutToast}</div>}
      </div>
    </div>
  );
};
