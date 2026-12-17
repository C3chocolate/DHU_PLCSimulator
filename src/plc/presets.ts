/// <reference types="vite/client" />
import { PlcProject } from './types';

export interface ProjectListItem {
  id: string;
  label: string;
  desc: string;
  source: 'proj' | 'preset';
  fileName?: string;
  project: PlcProject;
}

const rawProjModules = import.meta.glob<PlcProject>('../../proj/*.json', {
  eager: true,
  import: 'default',
});

export const PROJ_DIR_PROJECTS: ProjectListItem[] = Object.entries(rawProjModules)
  .map(([filePath, proj]) => {
    const fileName = filePath.split('/').pop() || filePath;
    if (!proj || !Array.isArray(proj.blocks) || !Array.isArray(proj.tags)) {
      return null;
    }
    const netCount = proj.blocks.reduce((sum, b) => sum + (b.networks?.length || 0), 0);
    return {
      id: `proj:${fileName}`,
      label: proj.name || fileName.replace(/\.json$/i, ''),
      desc: `proj/${fileName} · ${proj.tags.length} 个变量 · ${netCount} 个程序段`,
      source: 'proj' as const,
      fileName,
      project: proj,
    };
  })
  .filter((item): item is NonNullable<typeof item> => item !== null)
  .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));

export const BUILTIN_PRESETS: ProjectListItem[] = [
  {
    id: 'motor-seq',
    label: '电机顺序启停（演示）',
    desc: '按启动(K1)后电机1先启、延时5s电机2启；按停止(K2)后电机2先停、延时3s电机1停。',
    source: 'preset',
    project: {
      name: '示例_电机顺序启停',
      version: 1,
      clockMemoryEnabled: true,
      clockMemoryByte: 0,
      tags: [
        { id: 't1', name: '启动', dataType: 'Bool', address: '%I136.0', comment: 'K1 启动按钮' },
        { id: 't2', name: '停止', dataType: 'Bool', address: '%I136.1', comment: 'K2 停止按钮' },
        { id: 't3', name: '电机1', dataType: 'Bool', address: '%Q136.0', comment: '主电机 KM1' },
        { id: 't4', name: '电机2', dataType: 'Bool', address: '%Q136.1', comment: '辅电机 KM2' },
        { id: 't5', name: '停机延时标志', dataType: 'Bool', address: '%M10.0', comment: '触发后电机2立即停、电机1延时3s停' },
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
              id: 'n1',
              title: '主电机1 启停与延时保持',
              comment: '按下启动立即运行，停机延时 T2 到时后断开',
              nodes: [
                {
                  id: 'b1',
                  kind: 'branch',
                  branches: [
                    [{ id: 'n1-1', kind: 'contact', type: 'NO', operand: '启动' }],
                    [{ id: 'n1-2', kind: 'contact', type: 'NO', operand: '电机1' }],
                  ],
                },
                { id: 'n1-3', kind: 'contact', type: 'NC', operand: 'T2.Q' },
                { id: 'n1-4', kind: 'coil', type: 'OUT', operand: '电机1' },
              ],
            },
            {
              id: 'n2',
              title: 'T1：辅电机2 启动延时 5s',
              comment: '主电机1运行且未进入停机阶段时开始计时',
              nodes: [
                { id: 'n2-1', kind: 'contact', type: 'NO', operand: '电机1' },
                { id: 'n2-2', kind: 'contact', type: 'NC', operand: '停机延时标志' },
                { id: 'n2-3', kind: 'timer', type: 'TON', dbName: 'T1', pt: 'T#5s' },
              ],
            },
            {
              id: 'n3',
              title: '辅电机2 输出驱动 (%Q136.1)',
              comment: 'T1 延时 5s 到时启动，按下停止立即断开',
              nodes: [
                { id: 'n3-1', kind: 'contact', type: 'NO', operand: 'T1.Q' },
                { id: 'n3-2', kind: 'contact', type: 'NC', operand: '停机延时标志' },
                { id: 'n3-3', kind: 'coil', type: 'OUT', operand: '电机2' },
              ],
            },
            {
              id: 'n4',
              title: '停机延时锁存（电机2先停，电机1延时停）',
              comment: '运行中按停止后置位，待 T2 计时 3s 完成后自动复位',
              nodes: [
                {
                  id: 'b4',
                  kind: 'branch',
                  branches: [
                    [
                      { id: 'n4-1', kind: 'contact', type: 'NO', operand: '电机1' },
                      { id: 'n4-2', kind: 'contact', type: 'NO', operand: '停止' },
                    ],
                    [{ id: 'n4-3', kind: 'contact', type: 'NO', operand: '停机延时标志' }],
                  ],
                },
                { id: 'n4-4', kind: 'contact', type: 'NC', operand: 'T2.Q' },
                { id: 'n4-5', kind: 'coil', type: 'OUT', operand: '停机延时标志' },
              ],
            },
            {
              id: 'n5',
              title: 'T2：主电机1 停机延时 3s',
              comment: '延时 3s 到时后切断主电机1并复位停机标志',
              nodes: [
                { id: 'n5-1', kind: 'contact', type: 'NO', operand: '停机延时标志' },
                { id: 'n5-2', kind: 'timer', type: 'TON', dbName: 'T2', pt: 'T#3s' },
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
    source: 'preset',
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

export const PRESET_PROJECTS: ProjectListItem[] = [
  ...PROJ_DIR_PROJECTS,
  ...BUILTIN_PRESETS,
];
