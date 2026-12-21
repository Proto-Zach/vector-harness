// Vector's own panels: threads, context, chat, plot, browser and the tool tabs.
import { lazy, useEffect } from 'react'
import { z } from 'zod'
import {
  BookOpen,
  ChartLine,
  ChevronLeft,
  Clock3,
  Globe,
  List,
  ListFilter,
  MessageSquare,
  Monitor,
  PanelTopOpen,
  Plus,
  Server,
  SquareStack,
  SquareKanban,
  Terminal,
  Bot,
} from 'lucide-react'
import type { PanelKind, PanelProps } from './contract.js'
import { useWorkspace } from './context.js'
import { Chat, Threads } from '../ui-chat.js'
import { ContextView } from '../ui-dialogs.js'
import { CustomView } from '../ui-views.js'
import { ToolsPanel } from '../ToolsPanel.js'
import { IconBtn } from '../ui-base.js'

const Plot = lazy(() => import('./plot.js'))
const Browser = lazy(() => import('./browser.js'))

function ThreadsPanel({ host }: PanelProps) {
  const { thread, back, newThread } = useWorkspace()
  if (!thread) return <Threads />
  return (
    <>
      <div className="subhead">
        <IconBtn title="Back to threads" onClick={back}>
          <ChevronLeft size={18} />
        </IconBtn>
        <span className="cut grow">{thread.title}</span>
        <IconBtn title="Open in its own panel" onClick={() => host.open('chat', { thread: thread.id })}>
          <PanelTopOpen size={16} />
        </IconBtn>
        <IconBtn title="New thread" onClick={newThread}>
          <Plus size={16} />
        </IconBtn>
      </div>
      <Chat key={thread.id} t={thread} />
    </>
  )
}

type ChatState = { thread?: string }
function ChatPanel({ project, state, setState, setTitle }: PanelProps<ChatState>) {
  const t = project.threads.find((x) => x.id === state.thread)
  const name = !t ? '' : t === project.threads[0] ? 'Coordinator' : t.title
  useEffect(() => {
    if (name) setTitle(name)
  }, [name])
  if (!t)
    return (
      <div className="panel-pick">
        <p>{state.thread ? 'That thread is gone. ' : ''}Choose a thread to show here.</p>
        {project.threads.map((x, i) => (
          <button
            key={x.id}
            onClick={() => setState({ thread: x.id })}
          >
            <MessageSquare size={14} />
            <span className="cut">{i === 0 ? 'Coordinator' : x.title}</span>
          </button>
        ))}
      </div>
    )
  return <Chat key={t.id} t={t} lead={t === project.threads[0]} />
}

const tool = (
  kind: string,
  tab: 'Browser' | 'Terminal' | 'Servers' | 'Scheduled' | 'Desktop' | 'Environments' | 'Board',
  title: string,
  icon: PanelKind['icon'],
  description: string,
): PanelKind<{}> => ({
  kind,
  title,
  icon,
  description,
  singleton: true,
  initial: () => ({}),
  component: ({ project, view }) => <ToolsPanel tab={tab} project={project} view={view} />,
})

export const builtins: PanelKind<any>[] = [
  {
    kind: 'threads',
    title: 'Threads',
    icon: List,
    description: "The project's threads and the open thread.",
    singleton: true,
    initial: () => ({}),
    component: ThreadsPanel,
  },
  {
    kind: 'chat',
    title: 'Chat',
    icon: MessageSquare,
    description: 'One thread (or the coordinator) in its own panel. state: {thread: thread id}.',
    initial: () => ({}),
    component: ChatPanel,
  } satisfies PanelKind<ChatState>,
  {
    kind: 'context',
    title: 'Context',
    icon: BookOpen,
    description: 'Project instructions, memory and files.',
    singleton: true,
    initial: () => ({}),
    component: () => <ContextView />,
  },
  {
    kind: 'plot',
    title: 'Plot',
    icon: ChartLine,
    description:
      'A chart drawn from a Vega-Lite spec. state: {spec: Vega-Lite JSON with inline data.values} or {file: project path to a .vl.json spec}. data.url in a spec may name a CSV or JSON file in the project.',
    files: ['.vl.json', '.vega-lite.json'],
    fileState: (file) => ({ file }),
    initial: () => ({}),
    component: Plot,
    commands: {
      show: {
        description: 'Replace the chart with a new Vega-Lite spec (inline data) or a spec file in the project.',
        args: z.object({ spec: z.record(z.string(), z.unknown()).optional(), file: z.string().optional() }),
        effect: 'view',
      },
    },
  },
  {
    kind: 'browser',
    title: 'Browser',
    icon: Globe,
    description:
      'A live web browser in the workspace with its own saved sign-ins for this project. state: {url}.',
    desktopOnly: true,
    initial: () => ({ url: '' }),
    component: Browser,
    commands: {
      navigate: {
        description: 'Load a web page (http or https).',
        args: z.object({ url: z.string().min(1).max(2000) }),
        effect: 'view',
      },
      read: {
        description: 'Return the readable text of the page the user is looking at.',
        args: z.object({}),
        effect: 'share',
      },
    },
  },
  tool('agent-browser', 'Browser', 'Agent browser', Bot, 'The automated browser agents use with the browse tool.'),
  tool('terminal', 'Terminal', 'Terminal', Terminal, 'Run a PowerShell command in the project folder.'),
  tool('servers', 'Servers', 'Servers', Server, 'Run commands on enabled SSH hosts.'),
  tool('desktop', 'Desktop', 'Desktop', Monitor, 'Share a desktop window with agents.'),
  tool('environments', 'Environments', 'Environments', SquareStack, 'Project environments.'),
  tool('scheduled', 'Scheduled', 'Scheduled tasks', Clock3, 'Scheduled agent tasks.'),
  tool('board', 'Board', 'Board', SquareKanban, 'The project kanban board of K- cards.'),
  {
    kind: 'custom-view',
    title: 'Custom view',
    icon: ListFilter,
    description: 'A filtered view of threads.',
    singleton: true,
    initial: () => ({}),
    component: () => <CustomView />,
  },
]
