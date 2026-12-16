import { PlcProject } from './types';

export const PRESET_PROJECTS: { id: string; label: string; desc: string; project: PlcProject }[] = [
  {
    id: 'motor-seq',
    label: '基础实验三：电机顺序启停',
    desc: '按启动(K1)后电机1启→10s后电机2启→10s后电机1停→10s后电机2停，K2急停。',
    project: {
      name: '基础实验三_电机顺序启停',
      version: 1,
      clockMemoryEnabled: true,
      clockMemoryByte: 0,
      tags: [
        { id: 't1', name: '启动按钮', dataType: 'Bool', address: '%I136.0', comment: 'K1 开关' },
        { id: 't2', name: '停止按钮', dataType: 'Bool', address: '%I136.1', comment: 'K2 开关' },
        { id: 't3', name: '电机1', dataType: 'Bool', address: '%Q136.0', comment: '接触器 KM1' },
        { id: 't4', name: '电机2', dataType: 'Bool', address: '%Q136.1', comment: '接触器 KM2' },
        { id: 't5', name: '初始化步', dataType: 'Bool', address: '%M100.0', comment: '步进初态 (OB100置1)' },
        { id: 't6', name: '电机1启动步', dataType: 'Bool', address: '%M100.1', comment: '仅电机1运行(10s)' },
        { id: 't7', name: '双电机运行步', dataType: 'Bool', address: '%M100.2', comment: '电机1+2运行(10s)' },
        { id: 't8', name: '电机2延时停步', dataType: 'Bool', address: '%M100.3', comment: '仅电机2运行(10s)' },
      ],
      blocks: [
        {
          id: 'ob100',
          name: 'Startup',
          type: 'OB100',
          number: 100,
          networks: [
            {
              id: 'n-init',
              title: '上电初始化步进初态',
              comment: 'CPU 从 STOP 切到 RUN 时执行一次，置位 %M100.0',
              nodes: [
                { id: 'i1', kind: 'contact', type: 'NC', operand: '初始化步' },
                { id: 'i2', kind: 'coil', type: 'SET', operand: '初始化步' },
              ],
            },
          ],
        },
        {
          id: 'ob1',
          name: 'Main',
          type: 'OB1',
          number: 1,
          networks: [
            {
              id: 'n1',
              title: '步0：初始化步（等待启动或停止复位）',
              comment: '按停止按钮、或步3定时10s完成时回到初始步',
              nodes: [
                {
                  id: 'b1',
                  kind: 'branch',
                  branches: [
                    [{ id: 'n1-1', kind: 'contact', type: 'NO', operand: '停止按钮' }],
                    [
                      { id: 'n1-2', kind: 'contact', type: 'NO', operand: '电机2延时停步' },
                      { id: 'n1-3', kind: 'contact', type: 'NO', operand: 'T3.Q' },
                    ],
                    [
                      { id: 'n1-4', kind: 'contact', type: 'NO', operand: '初始化步' },
                      { id: 'n1-5', kind: 'contact', type: 'NC', operand: '电机1启动步' },
                    ],
                  ],
                },
                { id: 'n1-6', kind: 'coil', type: 'OUT', operand: '初始化步' },
              ],
            },
            {
              id: 'n2',
              title: '步1：电机1启动（定时10s）',
              comment: '在初态按下启动按钮后自锁进入步1',
              nodes: [
                {
                  id: 'b2',
                  kind: 'branch',
                  branches: [
                    [
                      { id: 'n2-1', kind: 'contact', type: 'NO', operand: '初始化步' },
                      { id: 'n2-2', kind: 'contact', type: 'NO', operand: '启动按钮' },
                    ],
                    [{ id: 'n2-3', kind: 'contact', type: 'NO', operand: '电机1启动步' }],
                  ],
                },
                { id: 'n2-4', kind: 'contact', type: 'NC', operand: '双电机运行步' },
                { id: 'n2-5', kind: 'contact', type: 'NC', operand: '停止按钮' },
                { id: 'n2-6', kind: 'coil', type: 'OUT', operand: '电机1启动步' },
              ],
            },
            {
              id: 'n3',
              title: 'T1：电机1启动后延时10s',
              comment: '可使用右上角仿真倍速(如 5x)快速验证',
              nodes: [
                { id: 'n3-1', kind: 'contact', type: 'NO', operand: '电机1启动步' },
                { id: 'n3-2', kind: 'timer', type: 'TON', dbName: 'T1', pt: 'T#10s' },
              ],
            },
            {
              id: 'n4',
              title: '步2：双电机同时运行（定时10s）',
              comment: 'T1 到时进入步2',
              nodes: [
                {
                  id: 'b4',
                  kind: 'branch',
                  branches: [
                    [
                      { id: 'n4-1', kind: 'contact', type: 'NO', operand: '电机1启动步' },
                      { id: 'n4-2', kind: 'contact', type: 'NO', operand: 'T1.Q' },
                    ],
                    [{ id: 'n4-3', kind: 'contact', type: 'NO', operand: '双电机运行步' }],
                  ],
                },
                { id: 'n4-4', kind: 'contact', type: 'NC', operand: '电机2延时停步' },
                { id: 'n4-5', kind: 'contact', type: 'NC', operand: '停止按钮' },
                { id: 'n4-6', kind: 'coil', type: 'OUT', operand: '双电机运行步' },
              ],
            },
            {
              id: 'n5',
              title: 'T2：双电机运行延时10s',
              comment: '',
              nodes: [
                { id: 'n5-1', kind: 'contact', type: 'NO', operand: '双电机运行步' },
                { id: 'n5-2', kind: 'timer', type: 'TON', dbName: 'T2', pt: 'T#10s' },
              ],
            },
            {
              id: 'n6',
              title: '步3：电机1停止、电机2继续运行（定时10s）',
              comment: 'T2 到时进入步3',
              nodes: [
                {
                  id: 'b6',
                  kind: 'branch',
                  branches: [
                    [
                      { id: 'n6-1', kind: 'contact', type: 'NO', operand: '双电机运行步' },
                      { id: 'n6-2', kind: 'contact', type: 'NO', operand: 'T2.Q' },
                    ],
                    [{ id: 'n6-3', kind: 'contact', type: 'NO', operand: '电机2延时停步' }],
                  ],
                },
                { id: 'n6-4', kind: 'contact', type: 'NC', operand: '初始化步' },
                { id: 'n6-5', kind: 'contact', type: 'NC', operand: '停止按钮' },
                { id: 'n6-6', kind: 'coil', type: 'OUT', operand: '电机2延时停步' },
              ],
            },
            {
              id: 'n7',
              title: 'T3：电机2单独运行延时10s后全停',
              comment: '',
              nodes: [
                { id: 'n7-1', kind: 'contact', type: 'NO', operand: '电机2延时停步' },
                { id: 'n7-2', kind: 'timer', type: 'TON', dbName: 'T3', pt: 'T#10s' },
              ],
            },
            {
              id: 'n8',
              title: '输出驱动：电机1 (%Q136.0)',
              comment: '步1和步2期间电机1运行',
              nodes: [
                {
                  id: 'b8',
                  kind: 'branch',
                  branches: [
                    [{ id: 'n8-1', kind: 'contact', type: 'NO', operand: '电机1启动步' }],
                    [{ id: 'n8-2', kind: 'contact', type: 'NO', operand: '双电机运行步' }],
                  ],
                },
                { id: 'n8-3', kind: 'coil', type: 'OUT', operand: '电机1' },
              ],
            },
            {
              id: 'n9',
              title: '输出驱动：电机2 (%Q136.1)',
              comment: '步2和步3期间电机2运行',
              nodes: [
                {
                  id: 'b9',
                  kind: 'branch',
                  branches: [
                    [{ id: 'n9-1', kind: 'contact', type: 'NO', operand: '双电机运行步' }],
                    [{ id: 'n9-2', kind: 'contact', type: 'NO', operand: '电机2延时停步' }],
                  ],
                },
                { id: 'n9-3', kind: 'coil', type: 'OUT', operand: '电机2' },
              ],
            },
          ],
        },
      ],
    },
  },
  {
    id: 'flash-exam',
    label: '考核练习：多模式频闪点灯',
    desc: '模拟期末独立考核：K1切换慢闪(0.5Hz)/快闪(2Hz)，K2启动5秒自动频闪并计数3次停止。',
    project: {
      name: '考核练习_多模式频闪点灯',
      version: 1,
      clockMemoryEnabled: true,
      clockMemoryByte: 0,
      tags: [
        { id: 'f1', name: '模式切换', dataType: 'Bool', address: '%I136.0', comment: 'K1: 0=慢闪(0.5Hz), 1=快闪(2Hz)' },
        { id: 'f2', name: '启动触发', dataType: 'Bool', address: '%I136.1', comment: 'K2: 启动一次5秒频闪' },
        { id: 'f3', name: '计数复位', dataType: 'Bool', address: '%I136.2', comment: 'K3: 复位计数器 C1' },
        { id: 'f4', name: '主指示灯', dataType: 'Bool', address: '%Q136.0', comment: 'DO0.0 频闪输出' },
        { id: 'f5', name: '运行状态灯', dataType: 'Bool', address: '%Q136.1', comment: 'DO0.1 定时运行中常亮' },
        { id: 'f6', name: '次数满报警灯', dataType: 'Bool', address: '%Q136.2', comment: 'DO0.2 触发满3次常亮' },
        { id: 'f7', name: '时钟2Hz', dataType: 'Bool', address: '%M0.3', comment: '系统时钟 2Hz (快闪)' },
        { id: 'f8', name: '时钟0_5Hz', dataType: 'Bool', address: '%M0.7', comment: '系统时钟 0.5Hz (慢闪)' },
        { id: 'f9', name: '频闪允许', dataType: 'Bool', address: '%M10.0', comment: '5s 脉冲运行中' },
      ],
      blocks: [
        {
          id: 'ob100',
          name: 'Startup',
          type: 'OB100',
          number: 100,
          networks: [],
        },
        {
          id: 'ob1',
          name: 'Main',
          type: 'OB1',
          number: 1,
          networks: [
            {
              id: 'fn1',
              title: '按下K2触发5秒脉冲定时 (TP)',
              comment: '次数未满3次时允许触发',
              nodes: [
                { id: 'fn1-1', kind: 'contact', type: 'P', operand: '启动触发' },
                { id: 'fn1-2', kind: 'contact', type: 'NC', operand: 'C1.Q' },
                { id: 'fn1-3', kind: 'timer', type: 'TP', dbName: 'T1', pt: 'T#5s' },
                { id: 'fn1-4', kind: 'coil', type: 'OUT', operand: '频闪允许' },
              ],
            },
            {
              id: 'fn2',
              title: '统计有效触发次数 (CTU, PV=3)',
              comment: '每次进入频闪加1，K3可清零',
              nodes: [
                { id: 'fn2-1', kind: 'contact', type: 'NO', operand: '频闪允许' },
                {
                  id: 'fn2-2',
                  kind: 'counter',
                  type: 'CTU',
                  dbName: 'C1',
                  pv: 3,
                  resetOperand: '计数复位',
                },
                { id: 'fn2-3', kind: 'coil', type: 'OUT', operand: '次数满报警灯' },
              ],
            },
            {
              id: 'fn3',
              title: '根据K1状态选择快闪(2Hz)或慢闪(0.5Hz)',
              comment: '使用系统时钟存储器 MB0',
              nodes: [
                { id: 'fn3-1', kind: 'contact', type: 'NO', operand: '频闪允许' },
                {
                  id: 'fb3',
                  kind: 'branch',
                  branches: [
                    [
                      { id: 'fn3-2', kind: 'contact', type: 'NC', operand: '模式切换' },
                      { id: 'fn3-3', kind: 'contact', type: 'NO', operand: '时钟0_5Hz' },
                    ],
                    [
                      { id: 'fn3-4', kind: 'contact', type: 'NO', operand: '模式切换' },
                      { id: 'fn3-5', kind: 'contact', type: 'NO', operand: '时钟2Hz' },
                    ],
                  ],
                },
                { id: 'fn3-6', kind: 'coil', type: 'OUT', operand: '主指示灯' },
              ],
            },
            {
              id: 'fn4',
              title: '运行状态指示灯',
              comment: '',
              nodes: [
                { id: 'fn4-1', kind: 'contact', type: 'NO', operand: '频闪允许' },
                { id: 'fn4-2', kind: 'coil', type: 'OUT', operand: '运行状态灯' },
              ],
            },
          ],
        },
      ],
    },
  },
  {
    id: 'auto-door',
    label: '第一部分：自动门控制装置',
    desc: '光电K1/K2感应开门，K3开门到位延时8s自动关门，关门时感应到人立即重新开门，K4关门到位。',
    project: {
      name: '第一部分_自动门控制',
      version: 1,
      clockMemoryEnabled: true,
      clockMemoryByte: 0,
      tags: [
        { id: 'd1', name: '光电K1', dataType: 'Bool', address: '%I136.0', comment: 'K1 门内光电开关' },
        { id: 'd2', name: '光电K2', dataType: 'Bool', address: '%I136.1', comment: 'K2 门外光电开关' },
        { id: 'd3', name: '开门限位K3', dataType: 'Bool', address: '%I136.2', comment: 'K3 开门到位' },
        { id: 'd4', name: '关门限位K4', dataType: 'Bool', address: '%I136.3', comment: 'K4 关门到位' },
        { id: 'd5', name: '开门KM1', dataType: 'Bool', address: '%Q136.0', comment: 'DO0.0 开门电机' },
        { id: 'd6', name: '关门KM2', dataType: 'Bool', address: '%Q136.1', comment: 'DO0.1 关门电机' },
        { id: 'd7', name: '有人感应', dataType: 'Bool', address: '%M100.0', comment: 'K1或K2触发' },
        { id: 'd8', name: '开门等待', dataType: 'Bool', address: '%M100.1', comment: '门已开，等待8s' },
      ],
      blocks: [
        {
          id: 'ob100',
          name: 'Startup',
          type: 'OB100',
          number: 100,
          networks: [],
        },
        {
          id: 'ob1',
          name: 'Main',
          type: 'OB1',
          number: 1,
          networks: [
            {
              id: 'dn1',
              title: '光电开关 K1 / K2 汇总',
              comment: '任一侧检测到人即置1',
              nodes: [
                {
                  id: 'db1',
                  kind: 'branch',
                  branches: [
                    [{ id: 'dn1-1', kind: 'contact', type: 'NO', operand: '光电K1' }],
                    [{ id: 'dn1-2', kind: 'contact', type: 'NO', operand: '光电K2' }],
                  ],
                },
                { id: 'dn1-3', kind: 'coil', type: 'OUT', operand: '有人感应' },
              ],
            },
            {
              id: 'dn2',
              title: '开门控制（关门中有人可立即中断并重新开门）',
              comment: '开门与关门互锁，碰到开门限位K3停止',
              nodes: [
                {
                  id: 'db2',
                  kind: 'branch',
                  branches: [
                    [{ id: 'dn2-1', kind: 'contact', type: 'NO', operand: '有人感应' }],
                    [{ id: 'dn2-2', kind: 'contact', type: 'NO', operand: '开门KM1' }],
                  ],
                },
                { id: 'dn2-3', kind: 'contact', type: 'NC', operand: '开门限位K3' },
                { id: 'dn2-4', kind: 'coil', type: 'OUT', operand: '开门KM1' },
              ],
            },
            {
              id: 'dn3',
              title: '开门到位后等待8s（期间再次感应则重新计时）',
              comment: '当开门限位K3触发且无人时开始8s计时',
              nodes: [
                { id: 'dn3-1', kind: 'contact', type: 'NO', operand: '开门限位K3' },
                { id: 'dn3-2', kind: 'contact', type: 'NC', operand: '有人感应' },
                { id: 'dn3-3', kind: 'timer', type: 'TON', dbName: 'T1', pt: 'T#8s' },
                { id: 'dn3-4', kind: 'coil', type: 'OUT', operand: '开门等待' },
              ],
            },
            {
              id: 'dn4',
              title: '关门控制（8s到自动关门，感应到人或K4到位停止）',
              comment: '',
              nodes: [
                {
                  id: 'db4',
                  kind: 'branch',
                  branches: [
                    [{ id: 'dn4-1', kind: 'contact', type: 'NO', operand: '开门等待' }],
                    [{ id: 'dn4-2', kind: 'contact', type: 'NO', operand: '关门KM2' }],
                  ],
                },
                { id: 'dn4-3', kind: 'contact', type: 'NC', operand: '有人感应' },
                { id: 'dn4-4', kind: 'contact', type: 'NC', operand: '开门KM1' },
                { id: 'dn4-5', kind: 'contact', type: 'NC', operand: '关门限位K4' },
                { id: 'dn4-6', kind: 'coil', type: 'OUT', operand: '关门KM2' },
              ],
            },
          ],
        },
      ],
    },
  },
  {
    id: 'blank',
    label: '空白工程 (CPU 314C-2 PN/DP)',
    desc: '从零开始编写梯形图与变量表，已预置 Startup [OB100] 与 Main [OB1]。',
    project: {
      name: '新建PLC项目',
      version: 1,
      clockMemoryEnabled: true,
      clockMemoryByte: 0,
      tags: [
        { id: 'b-t1', name: '启动', dataType: 'Bool', address: '%I136.0', comment: 'K1' },
        { id: 'b-t2', name: '停止', dataType: 'Bool', address: '%I136.1', comment: 'K2' },
        { id: 'b-t3', name: '输出1', dataType: 'Bool', address: '%Q136.0', comment: 'DO 0.0' },
      ],
      blocks: [
        {
          id: 'ob100',
          name: 'Startup',
          type: 'OB100',
          number: 100,
          networks: [
            {
              id: 'b-n0',
              title: '程序段 1',
              comment: 'CPU 上电启动时执行一次',
              nodes: [],
            },
          ],
        },
        {
          id: 'ob1',
          name: 'Main',
          type: 'OB1',
          number: 1,
          networks: [
            {
              id: 'b-n1',
              title: '程序段 1：起保停示例',
              comment: '点击选中元件可在上方工具栏添加/并联/删除',
              nodes: [
                {
                  id: 'b-br1',
                  kind: 'branch',
                  branches: [
                    [{ id: 'b-e1', kind: 'contact', type: 'NO', operand: '启动' }],
                    [{ id: 'b-e2', kind: 'contact', type: 'NO', operand: '输出1' }],
                  ],
                },
                { id: 'b-e3', kind: 'contact', type: 'NC', operand: '停止' },
                { id: 'b-e4', kind: 'coil', type: 'OUT', operand: '输出1' },
              ],
            },
          ],
        },
      ],
    },
  },
];
