export type JobPosting = {
  specialization?: string
  summary: string
  facts: {
    location: string
    period: string
    attendance: string
    attendanceNote?: string
  }
  responsibilities: readonly string[]
  qualifications: readonly string[]
  benefits: string
  applicationMaterials: string
  strengthsPlaceholder?: string
}

export type OpeningDetails = {
  id: string
  title: string
  team: string
  location?: string
  employment?: string
  posting: JobPosting
}

export type ApplicationDestination =
  | { type: 'email'; address: string }
  | { type: 'listing'; url: `https://${string}` }

export type Opening = OpeningDetails & { application?: ApplicationDestination }

const internshipFacts = {
  location: '广州市海珠区琶洲保利国际广场 7\u00a0楼',
  period: '3 至 6\u00a0个月',
  attendance: '每周 5\u00a0天',
  attendanceNote: '线下协作',
}

const portfolioSubmission = '作品可作为附件上传，也可在「个人优势」栏填写作品链接。'

export const draftOpenings: readonly OpeningDetails[] = [
  {
    id: 'user-growth',
    title: '增长运营 Builder 实习生',
    team: '增长运营',
    location: '广州琶洲',
    employment: '实习',
    posting: {
      specialization: '内容增长方向',
      summary: '基于高斯记忆已有的内容渠道，策划面向国内用户的 CatsCo 内容，持续优化从看到内容、注册到实际使用产品的路径。',
      facts: internshipFacts,
      responsibilities: [
        '从产品场景、用户反馈和行业趋势里找选题，为小红书、抖音、视频号和公众号策划图文、短视频等内容。',
        '结合曝光、点击、互动和注册转化数据，测试不同标题、封面和引导方式，迭代内容和投放策略。',
        '承接评论和私信，引导有需求的用户试用 CatsCo，把共性问题整理给产品和研发。',
        '用 AI 辅助调研、创意探索和复盘，与设计、产品和增长同事一起把方案做到发布。',
      ],
      qualifications: [
        '日常深度使用 AI 工具，能用于研究、创意和解决问题。',
        '具备选题、文案和脚本能力，有视觉判断，能把复杂的产品能力讲清楚。',
        '熟悉主流内容平台，理解用户为什么点击、互动和注册，愿意通过数据验证内容。',
        '愿意直接与用户沟通，能听懂并准确转述反馈。',
        '有自建 AI 工作流或 AI 项目经验优先。有内容账号、投放或社群运营经验加分。',
      ],
      benefits: '在已有的内容渠道上做真实的增长实验，从策划、发布到复盘跟进完整过程，也能直接了解用户如何开始使用 AI 产品。',
      applicationMaterials: `请上传简历，并提交一项能体现审美与创意能力的代表作品。请说明你负责的部分和实际结果。${portfolioSubmission}`,
      strengthsPlaceholder: '可填写内容作品链接，并简述你负责的部分和结果',
    },
  },
  {
    id: 'ai-native-engineering',
    title: 'Agent Harness 实习生（Agent核心研发方向）',
    team: '核心研发',
    location: '广州琶洲',
    employment: '实习',
    posting: {
      summary: '参与高斯记忆的 CLI Agent 开发，改进工具调用、上下文与记忆，以及 Agent 与人的交互，让它能更可靠地完成真实任务。',
      facts: internshipFacts,
      responsibilities: [
        '参与命令行 Agent 的设计与迭代，改善真实任务中的可靠性和易用性。',
        '完善任务中的工具调用、上下文管理和记忆，梳理何时应继续执行、何时应向用户确认。',
        '从真实使用和失败案例定位问题，读懂现有实现，再把方案做成能运行的改动。',
        '为关键流程编写测试、建立评测，用结果验证改动是否提高了任务完成质量。',
      ],
      qualifications: [
        '本科及以上在读，熟悉大模型 API、KV 缓存、Agent 执行循环、工具调用和任务规划，了解 Skills、MCP、记忆和多 Agent 协作。',
        '深度使用 Codex、Claude Code 等 AI 编程工具，有实际产出，能审查、测试并修改工具生成的代码。',
        '有可分享的 GitHub 项目，亲手参与过核心实现，能讲清个人贡献、技术取舍和验证结果。',
        '能主动发现问题、提出方案并动手验证。',
        '有 AI 研究、竞赛成果或开源贡献加分。',
      ],
      benefits: '参与 Agent 核心链路的实际研发，从定位问题、实现改动到搭建评测，了解怎样验证一个 Agent 在真实任务中确实变得更可靠。',
      applicationMaterials: '请上传简历，并提交一项代表项目。可在「GitHub 链接」栏填写仓库地址。请说明你负责的实现、技术取舍和验证结果。',
      strengthsPlaceholder: '可简述你负责的实现、技术取舍和验证结果',
    },
  },
  {
    id: 'experience-design-intern',
    title: '体验设计实习生',
    team: '体验设计',
    location: '广州琶洲',
    employment: '实习',
    posting: {
      specialization: 'CatsCo 产品方向',
      summary: '参与 CatsCo 的体验设计。找到用户从首次打开到完成任务的卡点，把方案做成可交互的原型，并和工程一起推进上线。',
      facts: internshipFacts,
      responsibilities: [
        '观察用户如何注册、上手和完成任务，结合使用日志与反馈定位问题，用任务完成率等数据检验改动。',
        '梳理信息架构、任务流程和页面状态，设计主流程与异常场景的交互和视觉方案。',
        '用 Claude、Cursor 等 AI 编程工具搭建可点击的高保真原型，亲自走通关键流程。',
        '与产品和工程确认组件、交互状态和边界情况，跟进联调与上线，整理可复用的组件和页面模板。',
      ],
      qualifications: [
        '本科及以上在校学生，经验不限。设计相关专业优先，其他专业也可用作品展示能力。',
        '会用 Figma 等设计工具，对 HTML、CSS、JavaScript 有基础了解或愿意动手学，能把界面做成可运行的原型。',
        '能说明设计解决了什么问题、为什么这么做，并根据反馈迭代。',
        '可长期实习优先。',
        '有独立作品、用 AI 搭建原型、设计动效或创意编程的经历加分。',
      ],
      benefits: '参与定义 CatsCo 的界面风格和组件规范，把设计落到真实产品。入职后有同事带教和定期 AI 培训，也能直接与创始人、工程和业务同事协作。',
      applicationMaterials: `请上传简历，并提交一项代表作品，课程项目或实验原型也可以。请说明你负责的部分、遇到的问题和改动结果。${portfolioSubmission}`,
      strengthsPlaceholder: '可填写作品链接，并简述你负责的部分和结果',
    },
  },
]

export const visibleOpenings: readonly Opening[] = import.meta.env.DEV ? draftOpenings : []

export async function fetchPublishedOpenings(signal: AbortSignal): Promise<Opening[]> {
  const response = await fetch('/api/recruiting/openings', { signal })
  if (!response.ok) throw new Error('暂时无法读取开放岗位。')
  const { jobs } = await response.json()
  if (!Array.isArray(jobs)) throw new Error('开放岗位数据无效。')
  return draftOpenings.flatMap((opening) => {
    const published = jobs.find((job) => job?.id === opening.id && typeof job.title === 'string' && job.title.trim())
    return published ? [{ ...opening, title: published.title }] : []
  })
}

export function applicationPath(id: string) {
  return `/careers/${id}/apply`
}

export function applicationLink(title: string, destination: ApplicationDestination) {
  if (destination.type === 'listing') {
    return { href: destination.url, label: '前往招聘平台' }
  }

  const subject = encodeURIComponent(`应聘 ${title} ｜ CatsCo`)
  return { href: `mailto:${destination.address}?subject=${subject}`, label: '通过邮件投递' }
}
