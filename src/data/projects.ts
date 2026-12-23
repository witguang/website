export type Project = {
  name: string;
  summary: string;
  stack: string[];
  status: '进行中' | '已上线' | '维护中' | '归档';
  featured?: boolean;
  links?: { label: string; href: string }[];
};

export const projects: Project[] = [
  {
    name: '项目交接卡 · Handover-hub',
    summary: '构建项目，多平台多设备的分布，通过项目交接卡管理项目。',
    stack: [],
    status: '进行中',
    featured: true,
  },
  {
    name: '视频工作台 · video-audio-workbench',
    summary: '一套 新歌曲 mv自动构建工作台。',
    stack: ['Python'],
    status: '进行中',
    featured: true,
  },
  {
    name: '个人网站编辑工作台 · content-studio',
    summary: '简单快捷编辑个人网站内容并同步更新GitHub与网站。',
    stack: ['Python'],
    status: '已上线',
    featured: true,
  },
];
