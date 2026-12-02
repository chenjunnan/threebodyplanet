import type { Objective, ObjectiveKind, Quest } from './quests';

const goal=(kind:ObjectiveKind,target:string,label:string):Objective=>({kind,target,label});
export const CHAPTER_NAME='第一章：未知世界的第一份报告';
export const BASE='landing-beacon';
export const QUESTS:readonly Quest[]=[
  {id:'landing',category:'MAIN',name:'着陆确认',description:'确认周围环境，打开扫描器，再激活着陆信标。',
    objectives:[goal('VISIT_REGION',BASE,'检查着陆区环境'),goal('USE_TOOL','scanner','打开扫描器（Tab）'),
      goal('SCAN_TARGET',BASE,'扫描并激活着陆信标')],reward:{exp:40,data:10}},
  {id:'survey',category:'MAIN',name:'初次勘察',requires:'landing',description:'沿导航路线搜寻三种目标，每个地点近距离扫描。',
    objectives:[goal('DISCOVER_POI','mineral','发现矿物样本'),goal('SCAN_TARGET','mineral','扫描矿物样本'),
      goal('SCAN_TARGET','landform','记录特殊地貌'),goal('SCAN_TARGET','relic','检查失联探测设备')],
    reward:{exp:110,data:30}},
  {id:'sky',category:'MAIN',name:'三恒星观察',requires:'survey',description:'到达观测点并扫描天空。记录当时可见的星盘及遮挡，也可播放归档时间轴寻找其他星盘。',
    objectives:[goal('REACH_LOCATION','sky','到达观测点'),goal('SCAN_TARGET','sky','扫描当前归档天空'),
      goal('SUBMIT_REPORT','sky','在日志中保存观测报告')],reward:{exp:80,data:20}},
  {id:'report',category:'MAIN',name:'勘察报告',requires:'sky',description:'返回着陆信标，用 E 提交勘察记录，再领取章节奖励。',
    objectives:[goal('RETURN_TO_BEACON',BASE,'返回着陆区'),goal('SUBMIT_REPORT',BASE,'提交扫描记录'),
      goal('USE_TOOL','chapter-review','在日志确认章节报告')],reward:{exp:150,data:60,unlock:'frontier'}},
  {id:'frontier',category:'SIDE',name:'边缘探测',requires:'report',description:'前往扩展测区，补充记载未标注异常。',
    objectives:[goal('VISIT_REGION','frontier','进入扩展测区'),goal('SCAN_TARGET','frontier','扫描异常目标')],
    reward:{exp:60,data:15}},
];
