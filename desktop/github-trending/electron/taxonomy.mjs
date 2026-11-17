/**
 * 分类体系 + 本地关键词规则（主进程侧）。
 * 规则能判定的项目直接定类；判不出或分数不够的才交给 AI 补漏。
 *
 * 注意：本文件与 renderer/lib/taxonomy.js 的分类数据必须保持一致
 * （scripts/idea-pipeline-check.js 会逐项比对）。
 */

export const CATEGORIES = [
  {
    id: 'agent-skill',
    label: 'AI Agent / Skills',
    color: '#8250df',
    keywords: [
      'agent', 'ai agent', 'autonomous agent', 'skills', 'mcp',
      'model context protocol', 'claude', 'claude code', 'cursor', 'copilot',
      'prompt', 'prompts', 'system prompt', 'workflow', 'langchain', 'langgraph',
      'crewai', 'autogen', 'autogpt', 'tool calling', 'function calling',
      '智能体', '技能', '提示词', '工作流'
    ]
  },
  {
    id: 'ai-model',
    label: 'AI 模型与推理',
    color: '#0969da',
    keywords: [
      'llm', 'gpt', 'transformer', 'inference', 'fine-tune', 'finetune',
      'fine tuning', 'lora', 'qlora', 'quantization', 'vllm', 'ollama', 'llama',
      'qwen', 'deepseek', 'mistral', 'gemma', 'diffusion', 'stable diffusion',
      'embedding', 'embeddings', 'tokenizer', 'pretrain', 'tensorrt', 'onnx',
      '模型推理', '微调', '量化', '训练框架'
    ]
  },
  {
    id: 'ai-app',
    label: 'AI 应用工具',
    color: '#bf3989',
    keywords: [
      'chatbot', 'rag', 'retrieval augmented', 'knowledge base', 'text-to-image',
      'text to image', 'text-to-video', 'text to video', 'tts', 'text to speech',
      'speech', 'asr', 'whisper', 'voice clone', 'writing assistant',
      'summarize', 'translation', 'ocr', 'chatgpt', 'ai assistant', 'ai chat',
      '知识库', '对话应用', '语音合成', '语音识别', '翻译工具'
    ]
  },
  {
    id: 'devtool',
    label: '开发工具',
    color: '#bc4c00',
    keywords: [
      'cli', 'toolkit', 'developer tool', 'vscode', 'vs code', 'editor', 'nvim',
      'neovim', 'vim', 'jetbrains', 'plugin', 'extension', 'linter', 'formatter',
      'debugger', 'build system', 'bundler', 'compiler', 'interpreter',
      'git hook', 'dotfiles', 'terminal', 'shell', 'tui', 'productivity',
      'code review', 'boilerplate', 'scaffold', 'monorepo', 'sdk', 'api client',
      '开发工具', '编辑器', '插件', '调试工具', '终端工具'
    ]
  },
  {
    id: 'frontend',
    label: '前端 / 全栈',
    color: '#1a7f37',
    keywords: [
      'react', 'vue', 'svelte', 'angular', 'nextjs', 'next.js', 'nuxt', 'astro',
      'remix', 'tailwind', 'tailwindcss', 'css', 'ui library', 'component library',
      'design system', 'web components', 'three.js', 'webgl',
      'frontend', 'front-end', 'full stack', 'fullstack', 'low code', 'low-code',
      'admin dashboard', 'landing page', '前端', '组件库', '低代码'
    ]
  },
  {
    id: 'mobile',
    label: '移动端 / 跨端',
    color: '#cf222e',
    keywords: [
      'flutter', 'react native', 'expo', 'android', 'ios', 'swiftui',
      'jetpack compose', 'kotlin multiplatform', 'ionic', 'capacitor',
      'cordova', 'xamarin', 'uniapp', 'uni-app', 'harmonyos', '小程序',
      '移动端', '安卓', '鸿蒙', '跨端'
    ]
  },
  {
    id: 'desktop',
    label: '桌面应用',
    color: '#6e40c9',
    keywords: [
      'electron', 'tauri', 'qt', 'gtk', 'wpf', 'winforms', 'javafx',
      'avalonia', 'pyqt', 'pyside', 'desktop app', 'desktop application',
      '桌面应用', '桌面端'
    ]
  },
  {
    id: 'backend',
    label: '后端 / 基础设施',
    color: '#0550ae',
    keywords: [
      'backend', 'microservice', 'api gateway', 'distributed', 'database', 'sql',
      'nosql', 'redis', 'postgres', 'postgresql', 'mysql', 'mongodb', 'kafka',
      'rabbitmq', 'message queue', 'docker', 'kubernetes', 'k8s', 'cloud native',
      'serverless', 'observability', 'monitoring', 'proxy',
      'load balancer', 'authentication', 'authorization',
      '后端', '数据库', '微服务', '容器编排', '网关'
    ]
  },
  {
    id: 'devops',
    label: '运维 / CI/CD',
    color: '#0a7ea4',
    keywords: [
      'devops', 'ci/cd', 'cicd', 'continuous integration', 'continuous delivery',
      'github actions', 'gitlab ci', 'jenkins', 'argocd', 'argo cd', 'helm',
      'ansible', 'terraform', 'pulumi', 'infrastructure as code',
      'docker compose', 'deployment', 'nginx', 'caddy', '运维', '部署',
      '持续集成', '发布流水线'
    ]
  },
  {
    id: 'data',
    label: '数据 / 爬虫',
    color: '#953800',
    keywords: [
      'data pipeline', 'etl', 'dataset', 'datasets', 'data analysis',
      'data visualization', 'analytics', 'crawler', 'scraper', 'scraping',
      'crawl', 'spider', 'pandas', 'polars', 'spark', 'flink', 'airflow',
      'data warehouse', 'dashboard', 'excel', 'csv', 'parquet',
      '数据', '爬虫', '数据分析', '数据可视化'
    ]
  },
  {
    id: 'security',
    label: '安全 / 逆向',
    color: '#a40e26',
    keywords: [
      'security', 'penetration', 'pentest', 'exploit', 'vulnerability', 'cve',
      'malware', 'reverse engineering', 'fuzzing', 'sandbox', 'encryption',
      'cryptography', 'zero trust', 'rbac',
      '安全', '渗透测试', '漏洞', '逆向', '加密'
    ]
  },
  {
    id: 'media',
    label: '音视频 / 图像',
    color: '#c2410c',
    keywords: [
      'video', 'audio', 'ffmpeg', 'streaming', 'image processing', 'opencv',
      'media player', 'subtitle', 'codec', 'screen capture', 'screenshot',
      '音视频', '图像处理', '播放器', '字幕', '录屏'
    ]
  },
  {
    id: 'game',
    label: '游戏 / 图形',
    color: '#0f766e',
    keywords: [
      'game engine', 'unity', 'unreal', 'godot', 'game', 'pygame', 'opengl',
      'vulkan', 'shader', 'ray tracing', '3d rendering', 'minecraft',
      '游戏', '游戏引擎', '渲染'
    ]
  },
  {
    id: 'web3',
    label: '区块链 / Web3',
    color: '#b45309',
    keywords: [
      'blockchain', 'ethereum', 'solidity', 'smart contract', 'web3', 'defi',
      'nft', 'bitcoin', 'crypto wallet', 'layer2',
      '智能合约', '区块链', '以太坊'
    ]
  },
  {
    id: 'testing',
    label: '测试 / 质量',
    color: '#1d4ed8',
    keywords: [
      'testing', 'test framework', 'e2e', 'end-to-end', 'unit test', 'playwright',
      'cypress', 'selenium', 'jest', 'pytest', 'vitest', 'mocking', 'qa',
      '自动化测试', '单元测试', '端到端'
    ]
  },
  {
    id: 'design',
    label: '设计 / UI 资源',
    color: '#db2777',
    keywords: [
      'figma', 'design tool', 'icon', 'icons', 'illustration', 'ui kit',
      'wireframe', 'prototype', 'color palette', 'font',
      '设计', '图标', '原型', '配色', '插画'
    ]
  },
  {
    id: 'productivity',
    label: '效率 / 自动化',
    color: '#4d7c0f',
    keywords: [
      'note-taking', 'note app', 'todo', 'task management', 'calendar',
      'markdown editor', 'knowledge management', 'pkm', 'second brain',
      'rss', 'bookmark', 'automation', 'zapier', 'n8n',
      '笔记', '待办', '日程', '自动化工具', '书签', '知识管理'
    ]
  },
  {
    id: 'iot',
    label: '嵌入式 / IoT',
    color: '#0369a1',
    keywords: [
      'iot', 'embedded', 'arduino', 'esp32', 'esp8266', 'raspberry pi',
      'firmware', 'rtos', 'micropython', 'robot', 'robotics',
      '嵌入式', '物联网', '单片机', '机器人'
    ]
  },
  {
    id: 'learn',
    label: '学习资源',
    color: '#7d4e00',
    keywords: [
      'awesome', 'roadmap', 'tutorial', 'tutorials', 'course', 'courses', 'book',
      'books', 'guide', 'handbook', 'cheatsheet', 'interview', 'learning',
      'study', 'examples', 'cookbook', 'curated list',
      '教程', '学习路线', '面试', '路线图', '指南'
    ]
  },
  {
    id: 'other',
    label: '其他 / 未分类',
    color: '#6e7781',
    keywords: []
  }
];

export const CATEGORY_MAP = new Map(CATEGORIES.map((c) => [c.id, c]));

export function categoryOf(id) {
  return CATEGORY_MAP.get(id) || CATEGORY_MAP.get('other');
}

const ASCII_ONLY = /^[\x20-\x7e]+$/;
const HIT_THRESHOLD = 4;

function escapeRe(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const COMPILED = CATEGORIES.filter((c) => c.keywords.length).map((c) => ({
  id: c.id,
  rules: c.keywords.map((kw) => {
    if (!ASCII_ONLY.test(kw)) return kw.toLowerCase();
    const body = escapeRe(kw.toLowerCase());
    return new RegExp(`(?<![a-z0-9])${body}(?:es|s)?(?![a-z0-9])`, 'i');
  })
}));

function hit(rule, text) {
  if (!text) return false;
  if (rule instanceof RegExp) return rule.test(text);
  return text.toLowerCase().includes(rule);
}

/**
 * 本地规则打分，命中阈值返回分类，否则返回 null 交给 AI。
 * 权重：topics 5 > 仓库名 4 > 描述 1
 */
export function localClassify({ name, description, topics }) {
  const nameText = (name || '').replace(/[-_]/g, ' ');
  const descText = description || '';
  const topicText = (topics || []).join(' ');

  const scored = [];
  for (const { id, rules } of COMPILED) {
    let score = 0;
    let hits = 0;
    for (const rule of rules) {
      if (hit(rule, topicText)) {
        score += 5;
        hits += 1;
      }
      if (hit(rule, nameText)) {
        score += 4;
        hits += 1;
      }
      if (hit(rule, descText)) {
        score += 1;
        hits += 1;
      }
    }
    if (score > 0) scored.push({ id, score, hits });
  }

  scored.sort((a, b) => b.score - a.score || b.hits - a.hits);
  const best = scored[0];
  if (!best || best.score < HIT_THRESHOLD) return null;

  const second = scored[1];
  if (second && best.score - second.score < 2 && best.hits < 2) return null;

  return { category: best.id, score: best.score };
}

export const CATEGORY_IDS = CATEGORIES.map((c) => c.id);
