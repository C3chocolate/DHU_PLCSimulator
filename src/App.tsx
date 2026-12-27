import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Cpu,
  Download,
  Eye,
  EyeOff,
  FileArchive,
  FileCode2,
  FolderOpen,
  Image as ImageIcon,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Square,
  Table2,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { LadEditor } from './components/LadEditor';
import { LabBenchPanel } from './components/LabBenchPanel';
import { TagTable } from './components/TagTable';
import { WatchTable } from './components/WatchTable';
import { S7PlcEngine } from './plc/engine';
import {
  BUILTIN_PRESETS,
  PRESET_PROJECTS,
  ProjectListItem,
} from './plc/presets';
import {
  exportProjectToScl,
  exportTiaProjectZip,
  TiaZipExportResult,
} from './plc/tiaExport';
import { exportProjectToTiaV14Html } from './plc/tiaHtmlExport';
import { genId } from './plc/treeOps';
import { PlcProject, PlcSnapshot, ProgramBlock } from './plc/types';

const STORAGE_KEY = 'dhu_s7_300_plc_sim_project_v1';

type ActiveView =
  | { kind: 'block'; blockId: string }
  | { kind: 'tags' }
  | { kind: 'watch' };

function loadInitialProject(): PlcProject {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved) as PlcProject;
      if (parsed && Array.isArray(parsed.blocks) && Array.isArray(parsed.tags)) {
        return parsed;
      }
    }
  } catch {
    // ignore corrupted localStorage
  }
  return structuredClone(PRESET_PROJECTS[0].project);
}

const MAX_HISTORY = 60;

interface ProjectHistory {
  past: PlcProject[];
  present: PlcProject;
  future: PlcProject[];
}

export const App: React.FC = () => {
  const [history, setHistory] = useState<ProjectHistory>(() => ({
    past: [],
    present: loadInitialProject(),
    future: [],
  }));
  const project = history.present;
  const lastEditTsRef = useRef<number>(0);

  const setProject = (
    updater: PlcProject | ((prev: PlcProject) => PlcProject),
    options?: { coalesce?: boolean }
  ) => {
    const now = Date.now();
    const shouldCoalesce =
      !!options?.coalesce && now - lastEditTsRef.current < 450;
    lastEditTsRef.current = now;

    setHistory((h) => {
      const next =
        typeof updater === 'function' ? updater(h.present) : updater;
      if (next === h.present) return h;
      if (shouldCoalesce && h.past.length > 0) {
        return { past: h.past, present: next, future: [] };
      }
      const nextPast =
        h.past.length >= MAX_HISTORY
          ? [...h.past.slice(h.past.length - MAX_HISTORY + 1), h.present]
          : [...h.past, h.present];
      return { past: nextPast, present: next, future: [] };
    });
  };

  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;

  const handleUndo = () => {
    setHistory((h) => {
      if (h.past.length === 0) return h;
      const previous = h.past[h.past.length - 1];
      return {
        past: h.past.slice(0, -1),
        present: previous,
        future: [h.present, ...h.future],
      };
    });
  };

  const handleRedo = () => {
    setHistory((h) => {
      if (h.future.length === 0) return h;
      const next = h.future[0];
      return {
        past: [...h.past, h.present],
        present: next,
        future: h.future.slice(1),
      };
    });
  };

  // Global keyboard shortcuts: Ctrl+Z (Undo), Ctrl+Y / Ctrl+Shift+Z (Redo)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const [activeView, setActiveView] = useState<ActiveView>(() => {
    const ob1 = loadInitialProject().blocks.find((b) => b.type === 'OB1');
    return { kind: 'block', blockId: ob1?.id ?? 'ob1' };
  });

  const [selectedNetworkId, setSelectedNetworkId] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [monitoring, setMonitoring] = useState<boolean>(true);
  const [simSpeed, setSimSpeed] = useState<number>(1);
  const [presetMenuOpen, setPresetMenuOpen] = useState<boolean>(false);
  const [exportGuide, setExportGuide] = useState<TiaZipExportResult | null>(null);
  const [projDirProjects, setProjDirProjects] = useState<ProjectListItem[]>([]);
  const [projApiAvailable, setProjApiAvailable] = useState<boolean>(false);
  const [linkedDirName, setLinkedDirName] = useState<string | null>(null);
  const dirHandleRef = useRef<FileSystemDirectoryHandle | null>(null);

  const readProjectsFromDirHandle = async (
    handle: FileSystemDirectoryHandle
  ): Promise<ProjectListItem[]> => {
    const items: ProjectListItem[] = [];
    const iter = (
      handle as unknown as {
        values(): AsyncIterableIterator<FileSystemHandle>;
      }
    ).values();
    for await (const entry of iter) {
      if (entry.kind !== 'file' || !entry.name.toLowerCase().endsWith('.json')) continue;
      try {
        const file = await (entry as FileSystemFileHandle).getFile();
        const parsed = JSON.parse(await file.text()) as PlcProject;
        if (parsed && Array.isArray(parsed.blocks) && Array.isArray(parsed.tags)) {
          const netCount = parsed.blocks.reduce(
            (sum, b) => sum + (b.networks?.length || 0),
            0
          );
          items.push({
            id: `proj:${entry.name}`,
            label: parsed.name || entry.name.replace(/\.json$/i, ''),
            desc: `${handle.name}/${entry.name} · ${parsed.tags.length} 变量 · ${netCount} 程序段`,
            source: 'proj',
            fileName: entry.name,
            project: parsed,
          });
        }
      } catch {
        // skip unreadable JSON
      }
    }
    items.sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
    return items;
  };

  const refreshProjDir = async () => {
    if (dirHandleRef.current) {
      try {
        const items = await readProjectsFromDirHandle(dirHandleRef.current);
        setProjDirProjects(items);
        return;
      } catch {
        dirHandleRef.current = null;
        setLinkedDirName(null);
      }
    }
    try {
      const resp = await fetch('/api/proj/list', { cache: 'no-store' });
      const ct = resp.headers.get('content-type') || '';
      if (resp.ok && ct.includes('application/json')) {
        const data = (await resp.json()) as { ok?: boolean; projects?: ProjectListItem[] };
        if (data.ok && Array.isArray(data.projects)) {
          setProjApiAvailable(true);
          setProjDirProjects(data.projects);
          return;
        }
      }
    } catch {
      // static / file:// mode without dev server API
    }
    setProjApiAvailable(false);
  };

  const handlePickLocalProjDir = async () => {
    const picker = (
      window as unknown as {
        showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle>;
      }
    ).showDirectoryPicker;
    if (!picker) {
      alert('当前浏览器不支持直接读取本地目录，请使用 Chrome/Edge，或通过 npm run dev 启动。');
      return;
    }
    try {
      const handle = await picker();
      dirHandleRef.current = handle;
      setLinkedDirName(handle.name);
      const items = await readProjectsFromDirHandle(handle);
      setProjDirProjects(items);
    } catch {
      // user cancelled picker
    }
  };

  useEffect(() => {
    void refreshProjDir();
  }, []);

  const engineRef = useRef<S7PlcEngine>(new S7PlcEngine());
  const projectRef = useRef<PlcProject>(project);
  const speedRef = useRef<number>(simSpeed);

  const [snapshot, setSnapshot] = useState<PlcSnapshot>(() =>
    engineRef.current.getSnapshot()
  );
  const [physicalInputs, setPhysicalInputs] = useState<Record<string, boolean>>(() =>
    engineRef.current.getPhysicalInputs()
  );

  projectRef.current = project;
  speedRef.current = simSpeed;

  // Persist project to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(project));
    } catch {
      // ignore quota errors
    }
  }, [project]);

  // Cyclic scan timer (50Hz UI tick, 20ms base delta * simSpeed)
  useEffect(() => {
    let lastTs = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const rawDt = Math.min(100, Math.max(1, now - lastTs));
      lastTs = now;
      engineRef.current.step(projectRef.current, rawDt * speedRef.current);
      setSnapshot(engineRef.current.getSnapshot());
    }, 33);
    return () => window.clearInterval(timer);
  }, []);

  const handleCpuStart = () => {
    engineRef.current.start(projectRef.current);
    setSnapshot(engineRef.current.getSnapshot());
  };

  const handleCpuStop = () => {
    engineRef.current.stop();
    setSnapshot(engineRef.current.getSnapshot());
  };

  const handleCpuMres = () => {
    engineRef.current.mres();
    setSnapshot(engineRef.current.getSnapshot());
  };

  const handleSetInput = (key: string, val: boolean) => {
    engineRef.current.setPhysicalInput(key, val);
    setPhysicalInputs(engineRef.current.getPhysicalInputs());
    setSnapshot(engineRef.current.getSnapshot());
  };

  const handleForceBit = (key: string, val: boolean) => {
    engineRef.current.forceMemoryBit(key, val);
    setSnapshot(engineRef.current.getSnapshot());
  };

  const handleUpdateBlock = (updated: ProgramBlock) => {
    setProject((prev) => ({
      ...prev,
      blocks: prev.blocks.map((b) => (b.id === updated.id ? updated : b)),
    }));
  };

  const handleAddFc = () => {
    const existingNums = project.blocks
      .filter((b) => b.type === 'FC')
      .map((b) => b.number);
    const nextNum = existingNums.length > 0 ? Math.max(...existingNums) + 1 : 1;
    const newFc: ProgramBlock = {
      id: genId('fc'),
      name: `Block_${nextNum}`,
      type: 'FC',
      number: nextNum,
      networks: [
        {
          id: genId('net'),
          title: '',
          comment: '',
          nodes: [],
        },
      ],
    };
    setProject((prev) => ({ ...prev, blocks: [...prev.blocks, newFc] }));
    setActiveView({ kind: 'block', blockId: newFc.id });
    setSelectedNetworkId(newFc.networks[0].id);
    setSelectedNodeId(null);
  };

  const handleDeleteFc = (fcId: string) => {
    setProject((prev) => ({
      ...prev,
      blocks: prev.blocks.filter((b) => b.id !== fcId),
    }));
    const ob1 = project.blocks.find((b) => b.type === 'OB1');
    setActiveView({ kind: 'block', blockId: ob1?.id ?? 'ob1' });
  };

  const handleLoadPreset = (presetId: string) => {
    const found = [...projDirProjects, ...BUILTIN_PRESETS].find(
      (p) => p.id === presetId
    );
    if (!found) return;
    engineRef.current.mres();
    const cloned = structuredClone(found.project);
    setProject(cloned);
    const ob1 = cloned.blocks.find((b) => b.type === 'OB1');
    setActiveView({ kind: 'block', blockId: ob1?.id ?? cloned.blocks[0].id });
    setSelectedNetworkId(ob1?.networks[0]?.id ?? null);
    setSelectedNodeId(null);
    setPresetMenuOpen(false);
    setSnapshot(engineRef.current.getSnapshot());
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(project, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project.name || 'plc_project'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportScl = () => {
    const sclText = exportProjectToScl(project);
    const blob = new Blob(['\uFEFF' + sclText], {
      type: 'text/plain;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project.name || 'plc_project'}_TIA_V14.scl`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportTiaZip = () => {
    const res = exportTiaProjectZip(project);
    setExportGuide(res);
  };

  const handleExportTiaHtml = (initialSection?: 'lad' | 'tags' | 'both') => {
    const sec =
      initialSection ?? (activeView.kind === 'tags' ? 'tags' : 'lad');
    const html = exportProjectToTiaV14Html(project, sec);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const suffix = sec === 'tags' ? 'TIA_V14_变量表' : 'TIA_V14_梯形图与变量表';
    a.download = `${project.name || 'plc_project'}_${suffix}.html`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const fileInputRef = useRef<HTMLInputElement>(null);
  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as PlcProject;
        if (parsed && Array.isArray(parsed.blocks) && Array.isArray(parsed.tags)) {
          engineRef.current.mres();
          setProject(parsed);
          const ob1 = parsed.blocks.find((b) => b.type === 'OB1');
          setActiveView({ kind: 'block', blockId: ob1?.id ?? parsed.blocks[0].id });
          setSelectedNetworkId(null);
          setSelectedNodeId(null);
          setSnapshot(engineRef.current.getSnapshot());
        } else {
          alert('JSON 文件格式不正确，无法导入。');
        }
      } catch {
        alert('解析 JSON 文件失败。');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const activeBlock =
    activeView.kind === 'block'
      ? project.blocks.find((b) => b.id === activeView.blockId) ??
        project.blocks.find((b) => b.type === 'OB1') ??
        project.blocks[0]
      : null;

  const isRun = snapshot.cpuMode === 'RUN';

  return (
    <div className="tia-shell">
      {/* Top TIA Portal Toolbar */}
      <header className="tia-topbar">
        <div className="topbar-left">
          <div className="tia-logo">
            <Cpu size={17} />
            <span>TIA Sim</span>
            <small>S7-300</small>
          </div>
          <input
            className="project-name-input"
            value={project.name}
            onChange={(e) =>
              setProject((p) => ({ ...p, name: e.target.value }), { coalesce: true })
            }
            title="项目名称"
          />

          <div className="history-controls">
            <button
              type="button"
              className="tb-btn tb-icon-btn"
              disabled={!canUndo}
              onClick={handleUndo}
              title={`撤销 (Ctrl+Z)${canUndo ? ` — 剩余 ${history.past.length} 步` : ''}`}
            >
              <Undo2 size={14} /> 撤销
            </button>
            <button
              type="button"
              className="tb-btn tb-icon-btn"
              disabled={!canRedo}
              onClick={handleRedo}
              title={`前进 (Ctrl+Y)${canRedo ? ` — 可重做 ${history.future.length} 步` : ''}`}
            >
              <Redo2 size={14} /> 前进
            </button>
          </div>

          <div className="preset-dropdown-wrap">
            <button
              type="button"
              className="tb-btn"
              onClick={() => {
                setPresetMenuOpen((o) => {
                  const next = !o;
                  if (next) void refreshProjDir();
                  return next;
                });
              }}
            >
              <FolderOpen size={14} /> 工程列表 ▾
            </button>
            {presetMenuOpen && (
              <div className="preset-menu">
                <div className="preset-section-title preset-section-bar">
                  <span>
                    {linkedDirName
                      ? `${linkedDirName}/ 目录（实时 · ${projDirProjects.length}）`
                      : `proj/ 目录（实时 · ${projDirProjects.length}）`}
                  </span>
                  <span className="preset-section-actions">
                    {(projApiAvailable || linkedDirName) && (
                      <button
                        type="button"
                        className="preset-mini-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          void refreshProjDir();
                        }}
                      >
                        刷新
                      </button>
                    )}
                    {!projApiAvailable && (
                      <button
                        type="button"
                        className="preset-mini-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handlePickLocalProjDir();
                        }}
                      >
                        {linkedDirName ? '换目录' : '关联本地目录'}
                      </button>
                    )}
                  </span>
                </div>
                {projDirProjects.length > 0 ? (
                  projDirProjects.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="preset-item"
                      onClick={() => handleLoadPreset(p.id)}
                    >
                      <strong>{p.label}</strong>
                      <span>{p.desc}</span>
                    </button>
                  ))
                ) : (
                  <div className="preset-empty">
                    {projApiAvailable || linkedDirName
                      ? '目录下暂无 .json 工程文件'
                      : '静态网页模式：点击右上「关联本地目录」可实时读取 proj/'}
                  </div>
                )}
                <div className="preset-section-title">预设工程</div>
                {BUILTIN_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="preset-item"
                    onClick={() => handleLoadPreset(p.id)}
                  >
                    <strong>{p.label}</strong>
                    <span>{p.desc}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            className="tb-btn tb-btn-tia"
            onClick={() => handleExportTiaHtml()}
            title="导出 1:1 还原 TIA Portal V14 外观的梯形图与变量表 HTML 页面（支持切换中文/英文、纯净白底截图与一键保存 3x 高清 PNG）"
          >
            <ImageIcon size={14} /> 导出 TIA 视图
          </button>
          <button
            type="button"
            className="tb-btn tb-btn-tia"
            onClick={handleExportTiaZip}
            title="一键打包导出 TIA Portal V14 (S7-300) 离线导入包 (.zip)，含符号表、可转 LAD 的 .awl 源文件、梯形图预览和导入说明"
          >
            <FileArchive size={14} /> 导出博途包
          </button>
          <button type="button" className="tb-btn" onClick={handleExportJson} title="导出仿真器工程 JSON">
            <Download size={14} /> 导出 JSON
          </button>
          <button
            type="button"
            className="tb-btn"
            onClick={handleExportScl}
            title="导出西门子 TIA Portal V14 外部源文件 (.scl)，可在博途「外部源文件」中一键生成块"
          >
            <FileCode2 size={14} /> 导出 SCL
          </button>
          <button
            type="button"
            className="tb-btn"
            onClick={() => fileInputRef.current?.click()}
            title="导入仿真器工程 JSON"
          >
            <Upload size={14} /> 导入
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json"
            style={{ display: 'none' }}
            onChange={handleImportJson}
          />
        </div>

        <div className="topbar-right">
          <div className="cpu-controls">
            <button
              type="button"
              className={`tb-cpu-btn run-btn ${isRun ? 'active' : ''}`}
              onClick={handleCpuStart}
              title="启动 CPU (执行 OB100 后循环扫描 OB1)"
            >
              <Play size={14} /> RUN
            </button>
            <button
              type="button"
              className={`tb-cpu-btn stop-btn ${!isRun ? 'active' : ''}`}
              onClick={handleCpuStop}
              title="停止 CPU"
            >
              <Square size={13} /> STOP
            </button>
            <button
              type="button"
              className="tb-cpu-btn"
              onClick={handleCpuMres}
              title="MRES 存储器复位"
            >
              <RotateCcw size={13} /> MRES
            </button>
          </div>

          <button
            type="button"
            className={`tb-btn mon-btn ${monitoring ? 'mon-active' : ''}`}
            onClick={() => setMonitoring((m) => !m)}
            title="在线监视（梯形图实时绿线能流）"
          >
            {monitoring ? <Eye size={14} /> : <EyeOff size={14} />}
            {monitoring ? '监视中' : '已关监视'}
          </button>

          <label className="speed-select" title="定时器仿真倍速">
            倍速
            <select
              value={simSpeed}
              onChange={(e) => setSimSpeed(Number(e.target.value))}
            >
              <option value={1}>1x</option>
              <option value={2}>2x</option>
              <option value={5}>5x</option>
            </select>
          </label>
        </div>
      </header>

      {/* Main 3-Pane Workspace */}
      <div className="tia-main">
        {/* Left Project Tree */}
        <aside className="tia-tree">
          <div className="tree-header">项目树 (Project tree)</div>
          <div className="tree-body">
            <div className="tree-plc-root">
              <Cpu size={14} />
              <span>PLC_1 [CPU 314C-2 PN/DP]</span>
            </div>

            <div className="tree-group">
              <div className="tree-group-title">
                <span>程序块 (Program blocks)</span>
                <button
                  type="button"
                  className="tree-add-btn"
                  title="添加新功能块 FC"
                  onClick={handleAddFc}
                >
                  <Plus size={13} />
                </button>
              </div>
              {project.blocks.map((blk) => {
                const isActive =
                  activeView.kind === 'block' && activeView.blockId === blk.id;
                const badge =
                  blk.type === 'FC' ? `FC${blk.number}` : blk.type;
                return (
                  <div
                    key={blk.id}
                    className={`tree-item ${isActive ? 'active' : ''}`}
                    onClick={() => {
                      setActiveView({ kind: 'block', blockId: blk.id });
                      setSelectedNetworkId(blk.networks[0]?.id ?? null);
                      setSelectedNodeId(null);
                    }}
                  >
                    <FileCode2 size={14} className="tree-icon-lad" />
                    <span className="tree-item-label">
                      {blk.name} [{badge}]
                    </span>
                    {blk.type === 'FC' && (
                      <button
                        type="button"
                        className="tree-del-btn"
                        title="删除 FC"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteFc(blk.id);
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="tree-group">
              <div className="tree-group-title">PLC 变量 (PLC tags)</div>
              <div
                className={`tree-item ${activeView.kind === 'tags' ? 'active' : ''}`}
                onClick={() => setActiveView({ kind: 'tags' })}
              >
                <Table2 size={14} className="tree-icon-tag" />
                <span>默认变量表 ({project.tags.length})</span>
              </div>
            </div>

            <div className="tree-group">
              <div className="tree-group-title">在线与诊断</div>
              <div
                className={`tree-item ${activeView.kind === 'watch' ? 'active' : ''}`}
                onClick={() => setActiveView({ kind: 'watch' })}
              >
                <Activity size={14} className="tree-icon-watch" />
                <span>监控表 & 时钟存储器</span>
              </div>
            </div>
          </div>

          <div className="tree-footer">
            <div>扫描周期: #{snapshot.scanCount}</div>
            <div>
              状态:{' '}
              <strong className={isRun ? 'status-run' : 'status-stop'}>
                {isRun ? 'RUN (运行中)' : 'STOP (已停止)'}
              </strong>
            </div>
          </div>
        </aside>

        {/* Center Editor Area */}
        <main className="tia-center">
          {activeView.kind === 'block' && activeBlock && (
            <LadEditor
              block={activeBlock}
              allBlocks={project.blocks}
              tags={project.tags}
              snapshot={snapshot}
              monitoring={monitoring}
              selectedNetworkId={selectedNetworkId}
              selectedNodeId={selectedNodeId}
              onSelect={(netId, nodeId) => {
                setSelectedNetworkId(netId);
                setSelectedNodeId(nodeId);
              }}
              onChangeBlock={handleUpdateBlock}
            />
          )}

          {activeView.kind === 'tags' && (
            <TagTable
              projectName={project.name}
              tags={project.tags}
              blocks={project.blocks}
              snapshot={snapshot}
              monitoring={monitoring}
              onChangeTags={(tags) => setProject((p) => ({ ...p, tags }))}
              onExportTiaTagHtml={() => handleExportTiaHtml('tags')}
            />
          )}

          {activeView.kind === 'watch' && (
            <WatchTable
              project={project}
              snapshot={snapshot}
              onChangeClock={(enabled, byte) =>
                setProject((p) => ({
                  ...p,
                  clockMemoryEnabled: enabled,
                  clockMemoryByte: byte,
                }))
              }
              onForceBit={handleForceBit}
            />
          )}
        </main>

        {/* Right Physical Lab Bench Simulator */}
        <aside className="tia-hardware-dock">
          <LabBenchPanel
            tags={project.tags}
            snapshot={snapshot}
            physicalInputs={physicalInputs}
            onSetInput={handleSetInput}
            onCpuStart={handleCpuStart}
            onCpuStop={handleCpuStop}
            onCpuMres={handleCpuMres}
          />
        </aside>
      </div>

      {/* TIA Portal V14 Export Guide Modal */}
      {exportGuide && (
        <div
          className="tia-modal-backdrop"
          onClick={() => setExportGuide(null)}
        >
          <div
            className="tia-modal"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="TIA Portal V14 离线导入指南"
          >
            <div className="tia-modal-header">
              <div className="tia-modal-title">
                <FileArchive size={16} />
                <span>已导出 TIA Portal V14 离线导入包</span>
              </div>
              <button
                type="button"
                className="tia-modal-close"
                onClick={() => setExportGuide(null)}
                aria-label="关闭"
              >
                <X size={16} />
              </button>
            </div>
            <div className="tia-modal-body">
              <div className="tia-modal-banner">
                压缩包 <code>{exportGuide.zipFileName}</code> 已开始下载，包内已附带{' '}
                <code>导入说明.txt</code>。解压后拷到装有博途 V14 的电脑按以下步骤导入即可：
              </div>

              <h4>导入步骤（S7-300 / CPU 314C-2 PN/DP）</h4>
              <ol className="tia-guide-steps">
                <li>
                  <strong>导入符号表</strong>：打开博途 V14 工程 → 展开 <code>PLC 变量</code> →
                  双击 <code>默认变量表</code> → 点击工具栏 <strong>导入</strong> → 选择{' '}
                  <code>*_变量表.xlsx</code>（如遇格式提示，切换文件类型改用 <code>*_变量表.sdf</code>）。
                </li>
                <li>
                  <strong>添加外部源文件</strong>：展开左侧项目树 <code>外部源文件</code> →
                  双击 <code>添加新外部文件</code> → 选择 <code>*_LAD可切换.awl</code>。
                </li>
                <li>
                  <strong>从源生成块</strong>：右键刚添加的 <code>.awl</code> 文件 → 点击{' '}
                  <strong>从源生成块</strong> → 确认覆盖，自动生成定时器 DB、OB100、OB1。
                </li>
                <li>
                  <strong>切换为 LAD 梯形图</strong>：在 <code>程序块</code> 中右键{' '}
                  <code>OB1</code>（及 <code>OB100</code>）→ <strong>切换编程语言 → LAD</strong>，
                  打开即得可编辑梯形图；最后点击编译保存即可生成 <code>.ap14</code> 工程。
                </li>
              </ol>

              <h4>压缩包内包含文件</h4>
              <ul className="tia-guide-files">
                {exportGuide.files.map((f) => (
                  <li key={f}>
                    <code>{f}</code>
                  </li>
                ))}
              </ul>
            </div>
            <div className="tia-modal-footer">
              <button
                type="button"
                className="tia-modal-ok"
                onClick={() => setExportGuide(null)}
              >
                知道了
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
