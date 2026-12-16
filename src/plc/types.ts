export type DataType = 'Bool' | 'Int' | 'Time';

export interface PlcTag {
  id: string;
  name: string;
  dataType: DataType;
  address: string; // e.g., %I136.0, %Q136.0, %M100.0, %MW10
  comment: string;
}

export type ContactType = 'NO' | 'NC' | 'P' | 'N';
export type CoilType = 'OUT' | 'OUT_NOT' | 'SET' | 'RESET';
export type TimerType = 'TON' | 'TOF' | 'TP';
export type CounterType = 'CTU' | 'CTD';
export type CompareOp = '==' | '!=' | '>' | '>=' | '<' | '<=';

export interface ContactNode {
  id: string;
  kind: 'contact';
  type: ContactType;
  operand: string; // Tag name or address e.g. %I136.0, "T1".Q, "C1".Q
}

export interface CoilNode {
  id: string;
  kind: 'coil';
  type: CoilType;
  operand: string; // Tag name or address e.g. %Q136.0, %M100.0
}

export interface TimerNode {
  id: string;
  kind: 'timer';
  type: TimerType;
  dbName: string; // e.g. T1, T2 (%DB1, %DB2)
  pt: string;     // e.g. T#10s, T#500ms, T#1m30s
  etOperand?: string; // optional e.g. %MW10
}

export interface CounterNode {
  id: string;
  kind: 'counter';
  type: CounterType;
  dbName: string; // e.g. C1
  pv: number;     // preset value e.g. 5
  resetOperand: string; // R (for CTU) or LD (for CTD), optional
  cvOperand?: string;   // optional %MWxx
}

export interface CompareNode {
  id: string;
  kind: 'compare';
  op: CompareOp;
  in1: string; // operand or literal e.g. C1.CV, %MW10, 5
  in2: string; // operand or literal
}

export interface MoveNode {
  id: string;
  kind: 'move';
  inVal: string;  // literal or operand
  outVal: string; // %MWxx or tag
}

export interface CallNode {
  id: string;
  kind: 'call';
  blockId: string; // FC block id
}

export interface BranchNode {
  id: string;
  kind: 'branch';
  branches: LadNode[][]; // 2+ parallel series chains
}

export type LadNode =
  | ContactNode
  | CoilNode
  | TimerNode
  | CounterNode
  | CompareNode
  | MoveNode
  | CallNode
  | BranchNode;

export interface LadNetwork {
  id: string;
  title: string;
  comment: string;
  nodes: LadNode[];
}

export type BlockType = 'OB1' | 'OB100' | 'FC';

export interface ProgramBlock {
  id: string;
  name: string; // e.g. "Main", "Startup", "Mode1"
  type: BlockType;
  number: number; // 1 for OB1, 100 for OB100, 1+ for FC
  networks: LadNetwork[];
}

export interface PlcProject {
  name: string;
  version: number;
  clockMemoryEnabled: boolean;
  clockMemoryByte: number; // default 0 -> %M0.0 .. %M0.7
  tags: PlcTag[];
  blocks: ProgramBlock[];
}

export interface TimerRuntime {
  dbName: string;
  type: TimerType;
  ptMs: number;
  etMs: number;
  q: boolean;
  prevIn: boolean;
  running: boolean;
}

export interface CounterRuntime {
  dbName: string;
  type: CounterType;
  pv: number;
  cv: number;
  q: boolean;
  prevPulse: boolean;
}

export interface NodeEvalState {
  powerIn: boolean;
  powerOut: boolean;
  operandValue?: boolean | number | string;
}

export interface PlcSnapshot {
  cpuMode: 'STOP' | 'RUN';
  scanCount: number;
  simTimeMs: number;
  inputs: Record<string, boolean>;   // e.g. "I136.0" -> true
  outputs: Record<string, boolean>;  // e.g. "Q136.0" -> true
  memoryBits: Record<string, boolean>; // e.g. "M100.0" -> true
  memoryWords: Record<string, number>; // e.g. "MW10" -> 42
  timers: Record<string, TimerRuntime>;
  counters: Record<string, CounterRuntime>;
  nodeStates: Record<string, NodeEvalState>;
  errors: string[];
}
