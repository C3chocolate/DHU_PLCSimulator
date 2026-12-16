import {
  CLOCK_MEMORY_BITS,
  PHYSICAL_INPUTS,
  PHYSICAL_OUTPUTS,
  parseTimeLiteral,
  resolveOperand,
} from './address';
import {
  CounterRuntime,
  LadNode,
  NodeEvalState,
  PlcProject,
  PlcSnapshot,
  ProgramBlock,
  TimerRuntime,
} from './types';

export class S7PlcEngine {
  private cpuMode: 'STOP' | 'RUN' = 'STOP';
  private scanCount = 0;
  private simTimeMs = 0;

  // Physical switch states (set by UI)
  private physicalInputs: Record<string, boolean> = {};

  // Process image & memory
  private inputs: Record<string, boolean> = {};
  private outputs: Record<string, boolean> = {};
  private memoryBits: Record<string, boolean> = {};
  private memoryWords: Record<string, number> = {};

  // Timers & Counters
  private timers: Record<string, TimerRuntime> = {};
  private counters: Record<string, CounterRuntime> = {};

  // Edge detection memory (keyed by nodeId)
  private edgePrev: Record<string, boolean> = {};

  // Last scan node power states for online monitoring
  private nodeStates: Record<string, NodeEvalState> = {};
  private errors: string[] = [];

  constructor() {
    for (const inp of PHYSICAL_INPUTS) {
      this.physicalInputs[inp.key] = false;
      this.inputs[inp.key] = false;
    }
    for (const out of PHYSICAL_OUTPUTS) {
      this.outputs[out.key] = false;
    }
  }

  public setPhysicalInput(key: string, value: boolean): void {
    this.physicalInputs[key] = value;
  }

  public getPhysicalInputs(): Record<string, boolean> {
    return { ...this.physicalInputs };
  }

  public getCpuMode(): 'STOP' | 'RUN' {
    return this.cpuMode;
  }

  public forceMemoryBit(bitKey: string, value: boolean): void {
    const k = bitKey.replace(/^%/, '').toUpperCase();
    if (k.startsWith('M') && !k.startsWith('MW')) {
      this.memoryBits[k] = value;
    } else if (k.startsWith('Q')) {
      this.outputs[k] = value;
    } else if (k.startsWith('I')) {
      this.physicalInputs[k] = value;
    }
  }

  public forceMemoryWord(wordKey: string, value: number): void {
    const k = wordKey.replace(/^%/, '').toUpperCase();
    if (k.startsWith('MW')) {
      this.memoryWords[k] = Math.trunc(value);
    }
  }

  /** MRES: Full memory reset */
  public mres(): void {
    this.cpuMode = 'STOP';
    this.scanCount = 0;
    this.simTimeMs = 0;
    this.memoryBits = {};
    this.memoryWords = {};
    this.timers = {};
    this.counters = {};
    this.edgePrev = {};
    this.nodeStates = {};
    this.errors = [];
    for (const out of PHYSICAL_OUTPUTS) {
      this.outputs[out.key] = false;
    }
  }

  /** Transition STOP -> RUN: executes Startup OB100 once */
  public start(project: PlcProject): void {
    if (this.cpuMode === 'RUN') return;
    this.cpuMode = 'RUN';
    this.errors = [];
    // Clear process image outputs on warm restart
    for (const out of PHYSICAL_OUTPUTS) {
      this.outputs[out.key] = false;
    }
    // Sync inputs before OB100
    for (const inp of PHYSICAL_INPUTS) {
      this.inputs[inp.key] = !!this.physicalInputs[inp.key];
    }
    this.nodeStates = {};
    const ob100 = project.blocks.find((b) => b.type === 'OB100');
    if (ob100) {
      this.executeBlock(ob100, project, 0, 0);
    }
  }

  /** Transition RUN -> STOP: outputs turn off (safe state) */
  public stop(): void {
    this.cpuMode = 'STOP';
    for (const out of PHYSICAL_OUTPUTS) {
      this.outputs[out.key] = false;
    }
    this.nodeStates = {};
  }

  /** Execute one S7-300 scan cycle */
  public step(project: PlcProject, deltaMs: number): void {
    // Always mirror physical inputs for display even in STOP
    for (const inp of PHYSICAL_INPUTS) {
      this.inputs[inp.key] = !!this.physicalInputs[inp.key];
    }

    if (this.cpuMode !== 'RUN') return;

    this.scanCount += 1;
    this.simTimeMs += deltaMs;
    this.errors = [];

    // 1. Update Clock Memory Byte (e.g. MB0: M0.0 .. M0.7)
    if (project.clockMemoryEnabled) {
      const byte = project.clockMemoryByte;
      for (const clk of CLOCK_MEMORY_BITS) {
        const phase = this.simTimeMs % clk.periodMs;
        this.memoryBits[`M${byte}.${clk.bit}`] = phase < clk.periodMs / 2;
      }
    }

    // 2. Execute Main [OB1]
    this.nodeStates = {};
    const ob1 = project.blocks.find((b) => b.type === 'OB1');
    if (ob1) {
      this.executeBlock(ob1, project, deltaMs, 0);
    }
  }

  private executeBlock(
    block: ProgramBlock,
    project: PlcProject,
    deltaMs: number,
    callDepth: number
  ): void {
    if (callDepth > 8) {
      this.errors.push(`FC 调用深度超过限制 (${block.name})`);
      return;
    }
    for (const network of block.networks) {
      this.evaluateSeries(network.nodes, true, project, deltaMs, callDepth);
    }
  }

  private evaluateSeries(
    nodes: LadNode[],
    initialPower: boolean,
    project: PlcProject,
    deltaMs: number,
    callDepth: number
  ): boolean {
    let power = initialPower;
    for (const node of nodes) {
      power = this.evaluateNode(node, power, project, deltaMs, callDepth);
    }
    return power;
  }

  private evaluateNode(
    node: LadNode,
    powerIn: boolean,
    project: PlcProject,
    deltaMs: number,
    callDepth: number
  ): boolean {
    switch (node.kind) {
      case 'contact': {
        const val = this.readBit(node.operand, project);
        let powerOut = false;
        if (node.type === 'NO') {
          powerOut = powerIn && val;
        } else if (node.type === 'NC') {
          powerOut = powerIn && !val;
        } else if (node.type === 'P') {
          const prev = !!this.edgePrev[node.id];
          this.edgePrev[node.id] = val;
          powerOut = powerIn && val && !prev;
        } else if (node.type === 'N') {
          const prev = !!this.edgePrev[node.id];
          this.edgePrev[node.id] = val;
          powerOut = powerIn && !val && prev;
        }
        this.nodeStates[node.id] = { powerIn, powerOut, operandValue: val };
        return powerOut;
      }

      case 'coil': {
        if (node.type === 'OUT') {
          this.writeBit(node.operand, powerIn, project);
        } else if (node.type === 'OUT_NOT') {
          this.writeBit(node.operand, !powerIn, project);
        } else if (node.type === 'SET') {
          if (powerIn) this.writeBit(node.operand, true, project);
        } else if (node.type === 'RESET') {
          if (powerIn) this.writeBit(node.operand, false, project);
        }
        const currentVal = this.readBit(node.operand, project);
        this.nodeStates[node.id] = {
          powerIn,
          powerOut: powerIn,
          operandValue: currentVal,
        };
        return powerIn;
      }

      case 'timer': {
        const dbKey = node.dbName.trim() || node.id;
        const ptMs = parseTimeLiteral(node.pt);
        let rt = this.timers[dbKey];
        if (!rt || rt.type !== node.type) {
          rt = {
            dbName: dbKey,
            type: node.type,
            ptMs,
            etMs: 0,
            q: false,
            prevIn: false,
            running: false,
          };
          this.timers[dbKey] = rt;
        }
        rt.ptMs = ptMs;

        if (node.type === 'TON') {
          if (powerIn) {
            rt.etMs = Math.min(ptMs, rt.etMs + deltaMs);
            rt.q = rt.etMs >= ptMs;
            rt.running = !rt.q;
          } else {
            rt.etMs = 0;
            rt.q = false;
            rt.running = false;
          }
        } else if (node.type === 'TOF') {
          if (powerIn) {
            rt.q = true;
            rt.etMs = 0;
            rt.running = false;
          } else {
            if (rt.prevIn || rt.running) {
              rt.running = true;
              rt.etMs = Math.min(ptMs, rt.etMs + deltaMs);
              if (rt.etMs >= ptMs) {
                rt.q = false;
                rt.running = false;
              } else {
                rt.q = true;
              }
            } else {
              rt.q = false;
            }
          }
        } else if (node.type === 'TP') {
          if (powerIn && !rt.prevIn && !rt.running) {
            rt.running = true;
            rt.etMs = 0;
            rt.q = ptMs > 0;
          }
          if (rt.running) {
            rt.etMs = Math.min(ptMs, rt.etMs + deltaMs);
            if (rt.etMs >= ptMs) {
              rt.q = false;
              rt.running = false;
            } else {
              rt.q = true;
            }
          } else if (!powerIn) {
            rt.etMs = 0;
          }
        }
        rt.prevIn = powerIn;

        if (node.etOperand && node.etOperand.trim()) {
          this.writeWord(node.etOperand, Math.round(rt.etMs), project);
        }

        this.nodeStates[node.id] = {
          powerIn,
          powerOut: rt.q,
          operandValue: rt.etMs,
        };
        return rt.q;
      }

      case 'counter': {
        const dbKey = node.dbName.trim() || node.id;
        let rt = this.counters[dbKey];
        if (!rt || rt.type !== node.type) {
          rt = {
            dbName: dbKey,
            type: node.type,
            pv: node.pv,
            cv: 0,
            q: false,
            prevPulse: false,
          };
          this.counters[dbKey] = rt;
        }
        rt.pv = node.pv;
        const resetBit = node.resetOperand.trim()
          ? this.readBit(node.resetOperand, project)
          : false;

        if (node.type === 'CTU') {
          if (resetBit) {
            rt.cv = 0;
          } else if (powerIn && !rt.prevPulse) {
            if (rt.cv < 32767) rt.cv += 1;
          }
          rt.q = rt.cv >= rt.pv;
        } else {
          // CTD
          if (resetBit) {
            rt.cv = rt.pv;
          } else if (powerIn && !rt.prevPulse) {
            if (rt.cv > -32768) rt.cv -= 1;
          }
          rt.q = rt.cv <= 0;
        }
        rt.prevPulse = powerIn;

        if (node.cvOperand && node.cvOperand.trim()) {
          this.writeWord(node.cvOperand, rt.cv, project);
        }

        this.nodeStates[node.id] = {
          powerIn,
          powerOut: rt.q,
          operandValue: rt.cv,
        };
        return rt.q;
      }

      case 'compare': {
        const v1 = this.readWordOrValue(node.in1, project);
        const v2 = this.readWordOrValue(node.in2, project);
        let cmp = false;
        switch (node.op) {
          case '==': cmp = v1 === v2; break;
          case '!=': cmp = v1 !== v2; break;
          case '>': cmp = v1 > v2; break;
          case '>=': cmp = v1 >= v2; break;
          case '<': cmp = v1 < v2; break;
          case '<=': cmp = v1 <= v2; break;
        }
        const powerOut = powerIn && cmp;
        this.nodeStates[node.id] = {
          powerIn,
          powerOut,
          operandValue: `${v1} ${node.op} ${v2}`,
        };
        return powerOut;
      }

      case 'move': {
        if (powerIn) {
          const val = this.readWordOrValue(node.inVal, project);
          this.writeWord(node.outVal, val, project);
        }
        this.nodeStates[node.id] = {
          powerIn,
          powerOut: powerIn,
          operandValue: this.readWordOrValue(node.inVal, project),
        };
        return powerIn;
      }

      case 'call': {
        if (powerIn) {
          const target = project.blocks.find((b) => b.id === node.blockId);
          if (target) {
            this.executeBlock(target, project, deltaMs, callDepth + 1);
          }
        }
        this.nodeStates[node.id] = { powerIn, powerOut: powerIn };
        return powerIn;
      }

      case 'branch': {
        let anyOut = false;
        for (const subChain of node.branches) {
          const subOut = this.evaluateSeries(
            subChain,
            powerIn,
            project,
            deltaMs,
            callDepth
          );
          if (subOut) anyOut = true;
        }
        this.nodeStates[node.id] = { powerIn, powerOut: anyOut };
        return anyOut;
      }
    }
  }

  private readBit(operand: string, project: PlcProject): boolean {
    const parsed = resolveOperand(operand, project.tags);
    switch (parsed.area) {
      case 'I':
        return !!this.inputs[parsed.bitKey];
      case 'Q':
        return !!this.outputs[parsed.bitKey];
      case 'M':
        return !!this.memoryBits[parsed.bitKey];
      case 'TIMER_Q': {
        // Also check counters in case user named a counter without C prefix
        if (this.timers[parsed.dbName]) return this.timers[parsed.dbName].q;
        if (this.counters[parsed.dbName]) return this.counters[parsed.dbName].q;
        return false;
      }
      case 'COUNTER_Q': {
        if (this.counters[parsed.dbName]) return this.counters[parsed.dbName].q;
        if (this.timers[parsed.dbName]) return this.timers[parsed.dbName].q;
        return false;
      }
      default:
        return false;
    }
  }

  private writeBit(operand: string, value: boolean, project: PlcProject): void {
    const parsed = resolveOperand(operand, project.tags);
    if (parsed.area === 'Q') {
      this.outputs[parsed.bitKey] = value;
    } else if (parsed.area === 'M') {
      this.memoryBits[parsed.bitKey] = value;
    }
  }

  private readWordOrValue(operand: string, project: PlcProject): number {
    const parsed = resolveOperand(operand, project.tags);
    switch (parsed.area) {
      case 'LITERAL_INT':
        return parsed.value;
      case 'MW':
        return this.memoryWords[parsed.wordKey] ?? 0;
      case 'TIMER_ET':
        return Math.round(this.timers[parsed.dbName]?.etMs ?? 0);
      case 'COUNTER_CV':
        return this.counters[parsed.dbName]?.cv ?? 0;
      case 'I':
        return this.inputs[parsed.bitKey] ? 1 : 0;
      case 'Q':
        return this.outputs[parsed.bitKey] ? 1 : 0;
      case 'M':
        return this.memoryBits[parsed.bitKey] ? 1 : 0;
      default:
        return 0;
    }
  }

  private writeWord(operand: string, value: number, project: PlcProject): void {
    const parsed = resolveOperand(operand, project.tags);
    if (parsed.area === 'MW') {
      this.memoryWords[parsed.wordKey] = Math.trunc(value);
    }
  }

  public getSnapshot(): PlcSnapshot {
    const timersCopy: Record<string, TimerRuntime> = {};
    for (const [k, v] of Object.entries(this.timers)) {
      timersCopy[k] = { ...v };
    }
    const countersCopy: Record<string, CounterRuntime> = {};
    for (const [k, v] of Object.entries(this.counters)) {
      countersCopy[k] = { ...v };
    }
    return {
      cpuMode: this.cpuMode,
      scanCount: this.scanCount,
      simTimeMs: this.simTimeMs,
      inputs: { ...this.inputs },
      outputs: { ...this.outputs },
      memoryBits: { ...this.memoryBits },
      memoryWords: { ...this.memoryWords },
      timers: timersCopy,
      counters: countersCopy,
      nodeStates: { ...this.nodeStates },
      errors: [...this.errors],
    };
  }
}
