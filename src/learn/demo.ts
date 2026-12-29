import { setTimeout as wait } from 'node:timers/promises'
import { moreProblems, problems, type Session } from './practice.js'
import {
  answered,
  currentIdea,
  landing,
  nextIdea,
  questions,
  unjudged,
  type Step,
  type Stored,
} from './tutor.js'

// A scripted tutor for the offline demo model. It writes the same tagged
// replies as a real one, so the whole lesson loop runs without an account.

const ideas = {
  mixture: {
    predict: `@@question choice
A narrow beam of sunlight enters a glass prism and lands on a white wall as a rainbow band. What do you think the prism did?
@@option right
It spread out colors that were already in the light.
@@option
It added color to light that had none before.
@@option
It heated the light until the light began to glow.
@@why
The prism bends each color by a slightly different amount, so colors that arrived together leave in different directions.`,
    teach: `@@say
Suppose the prism *added* the colors. Then a second prism, turned the other way, should add even more. When you try it, the opposite happens: the band folds back into **white** light.

So nothing was added. The colors were in the beam all along, and the glass only sent each one a slightly different way.

What makes one color differ from another is its **wavelength**, the distance from one crest of the light wave to the next:

- blue: about $450$ nm
- red: about $650$ nm

So sunlight is many wavelengths travelling together, and we see that mixture as white.`,
    check: `@@question choice
You put a piece of red glass in front of a white lamp and the light on the wall turns red. Which explanation fits?
@@option right
The glass lets red through and absorbs most other colors.
@@option
The glass stretches every wave until its color is red.
@@option
The glass pours a red color into light that had none.
@@why
Red was already part of the white light. The glass takes away the other wavelengths.`,
    repair: `@@say
Think of the light as a crowd leaving a stadium, where each person wears one color of shirt. From far away the crowd looks like no color in particular.

Now put a gate at the exit that only lets red shirts through. Outside you see a red crowd. The gate didn't dye anybody's shirt. It **held the others back**.

White light works the same way: every wavelength is already there. Glass, paint and prisms only sort them or remove some.`,
    again: `@@question choice
A blue filter covers a white lamp. A second, red filter is placed after it, and almost no light gets through. Why?
@@option right
The first filter removed the red light the second one passes.
@@option
The second filter turns the blue light into invisible heat rays.
@@option
The two filters add their colors together and make black light.
@@why
Filters only remove. After the blue filter there is hardly any red left for the red filter to let through.`,
  },
  scatter: {
    predict: `@@question choice
Air molecules are far smaller than any wavelength of visible light. When sunlight passes them, a little of it is knocked off in all directions. Which light do you expect to be knocked aside most?
@@option right
Blue light, which has the shorter wavelength.
@@option
Red light, which has the longer wavelength.
@@option
Both alike, since air has no color of its own.
@@why
The shorter the wave, the more strongly something as tiny as a molecule disturbs it.`,
    teach: `@@say
A light wave makes the charges in an air molecule wobble, and wobbling charges send out light of their own, in all directions. That is **scattering**.

A shorter wave has a higher frequency, so it shakes the charges faster, and faster shaking radiates much more strongly. For particles this small, the strength goes as

$$\\text{scattering} \\propto \\frac{1}{\\lambda^4}$$

Put in the two wavelengths you know:

$$\\left(\\frac{650}{450}\\right)^4 \\approx 4.4$$

So air scatters blue light about four times as strongly as red. Most red light carries straight on. Move the slider from red toward violet and watch how steeply it climbs:

\`\`\`demo
title: How strongly air scatters light of each wavelength, compared with red
slider Wavelength (nm) w: 400 to 700, start 650, step 10
let s: (650/w)^4
show Times as strong as red: s
x: Wavelength (nm), 400 to 700
y: Scattering, 0 to 8
curve Scattering: (650/x)^4
points Your light: (w, s)
\`\`\``,
    check: `@@question choice
Light with a wavelength of 400 nm and light of 800 nm cross the same clean air. How does their scattering compare?
@@option right
The 400 nm light scatters about 16 times as much.
@@option
The 400 nm light scatters about 2 times as much.
@@option
The 800 nm light scatters about 16 times as much.
@@why
Half the wavelength means $2^4 = 16$ times the scattering, because the strength goes as $1/\\lambda^4$.`,
    repair: `@@say
Take it in two small steps.

**Which one scatters more?** The *shorter* wave. It shakes the charges in a molecule faster, and that sends out more light.

**How much more?** The strength follows the fourth power, so multiply the ratio of the wavelengths by itself four times. If one wavelength is $3$ times shorter:

$$3 \\times 3 \\times 3 \\times 3 = 81$$

It scatters $81$ times as much, not $3$ times. A modest difference in wavelength becomes a large difference in scattering.`,
    again: `@@question choice
Wave A has half the wavelength of wave B. Both cross clean air. Which statement is true?
@@option right
A scatters more, by a factor of 2 × 2 × 2 × 2.
@@option
A scatters more, by a factor of exactly 2.
@@option
B scatters more, by a factor of 2 × 2 × 2 × 2.
@@why
The shorter wave scatters more, and the ratio of wavelengths counts four times over: $2^4 = 16$.`,
  },
  sky: {
    predict: `@@question choice
The Moon has almost no air. An astronaut there stands in full daylight and looks up, away from the Sun. What color is the sky?
@@option right
Black, as nothing up there sends light down.
@@option
White, as sunlight arrives there unfiltered.
@@option
Blue, as sunlight is the same as on Earth.
@@why
Without air, sunlight travels straight past. No light reaches your eye from an empty part of the sky.`,
    teach: `@@say
Look at a patch of sky away from the Sun. Sunlight crossing that patch was heading somewhere else. You only see light from there if something **turned it toward you**.

On the Moon nothing does, so the sky is black even at noon. On Earth, air does. And you know which light air turns aside most: the short wavelengths.

\`\`\`svg
<svg viewBox="0 0 480 230"><title>Sunlight passes overhead, and air turns some of its blue toward you</title>
<circle cx="50" cy="60" r="24" fill="yellow"/><text x="50" y="112" text-anchor="middle">Sun</text>
<line x1="90" y1="60" x2="450" y2="60" stroke="ink" marker-end="arrow"/><text x="350" y="42">sunlight</text>
<circle cx="240" cy="60" r="7" fill="soft"/><text x="240" y="36" text-anchor="middle" fill="soft">air</text>
<line x1="240" y1="72" x2="240" y2="172" stroke="blue" stroke-width="3" marker-end="arrow"/><text x="254" y="126" fill="ink">mostly blue</text>
<circle cx="240" cy="190" r="8"/><text x="260" y="196">you</text>
<line x1="20" y1="212" x2="460" y2="212" stroke="faint"/></svg>
\`\`\`

So from every direction, scattered light that is rich in blue reaches your eye.

Violet is shorter still, so why isn't the sky violet? Sunlight contains less of it, and our eyes are less sensitive to it. The mixture that arrives looks blue.`,
    check: `@@question choice
At sunset, sunlight crosses far more air before it reaches you. Why does the Sun itself look orange or red then?
@@option right
Most of the blue was scattered out of the beam on the way.
@@option
The evening air is cooler and gives off a reddish light.
@@option
The Sun sends out more red light at the end of the day.
@@why
A longer path scatters away more of the blue, and what is left in the direct beam is mostly orange and red.`,
    repair: `@@say
Follow one beam of sunlight and keep count. Say it starts with $100$ parts blue and $100$ parts red, and each stretch of air removes half of the blue but only a tenth of the red. (Made-up numbers, to show the pattern.)

| Stretches of air | Blue left | Red left |
|---|---|---|
| 0 | 100 | 100 |
| 1 | 50 | 90 |
| 3 | 12.5 | 73 |

The blue that left the beam is what people elsewhere see as **blue sky**. What stays in the beam grows redder the more air it crosses.`,
    again: `@@question choice
You look straight up at noon and see blue. Where was that blue light heading before it reached you?
@@option right
Past you, until air molecules turned some of it your way.
@@option
Straight to you, from a blue layer at the top of the air.
@@option
Up to you from the sea, and then back down off the clouds.
@@why
It was ordinary sunlight on its way elsewhere. Air scattered some of it, mostly the blue, toward your eye.`,
  },
} as const

const plan = `@@known
This offline demo always teaches the same small lesson, whatever goal you typed. It assumes you have seen a rainbow and know that light travels in straight lines. What it builds is how light and air act on each other.
@@idea mixture
title: White light is a mixture
needs: none
claim: Sunlight is many colors travelling together, and each color is a wavelength.
@@idea scatter
title: Air scatters blue most
needs: mixture
claim: Air molecules turn short wavelengths aside far more strongly than long ones.
@@idea sky
title: The sky is scattered light
needs: mixture, scatter
claim: The sky is blue because the light air turns toward us is mostly blue.`

const wrapUp = `@@say
Put the three ideas in a row:

1. Sunlight is a **mixture** of wavelengths.
2. Air turns **short wavelengths** aside far more than long ones, as $1/\\lambda^4$.
3. The sky is the light that air **turned toward you**, so it looks blue. The light left in the beam is short of blue, so a low Sun looks red.

Something to try: shine a white torch through a glass of water with a few drops of milk in it. From the side the water looks bluish, and from the end the light looks orange.

That is the end of the demo. Choose a model in a new lesson to learn something of your own.`

const cards = {
  mixture: `@@card mixture
A prism spreads white light into colors. Where were those colors before the light met the glass?
@@back
Already in the light. White light is a mixture of wavelengths, and the prism only separates them.`,
  scatter: `@@card scatter
Why does clean air turn blue light aside far more than red?
@@back
Air molecules scatter short wavelengths much more strongly, as $1/\\lambda^4$, and blue is shorter than red.`,
  sky: `@@card sky
Why is the sky blue in a direction where there is no Sun?
@@back
The light from there is sunlight that air turned toward you, and air turns blue aside most.
@@card sky
Why does a low Sun look red?
@@back
Its light crosses more air, which has scattered most of the blue out of the beam.`,
}

// Practice for the concepts this demo teaches. needs holds idea ids.
type Problem = {
  needs: string[]
  ask: string
  hints: string[]
  // Words that a good open answer is likely to contain.
  look?: RegExp
  right: string
  missed: string
}
const exercises: Problem[] = [
  {
    needs: ['mixture'],
    ask: `@@question open
A stage has only white lamps. The designer hangs a sheet of green plastic in front of one, and the floor turns green, but also clearly darker than before. Why darker?
@@why
A good answer says that the white light held many colors and that the plastic took most of them away, so less light is left.`,
    hints: [
      'Compare what enters the plastic with what comes out on the other side.',
      'Does the plastic make any light of its own? If not, where can the green have come from?',
      'Count the colors that arrive at the plastic. Now follow the ones that aren’t green.',
    ],
    look: /absorb|block|remov|filter|less light|tak(?:e|es|ing) away|other colou?rs|mix/i,
    right:
      'You followed the light instead of the plastic, and that settles it. **White light is a mixture**, so the sheet can only take colors away. The floor gets the green that was there all along and loses the rest, which is why it is darker.',
    missed:
      'Follow the light through the sheet. **White light is a mixture** of colors, and the plastic makes none of its own. It lets the green part through and absorbs most of the others. What reaches the floor is a part of what was there before, and a part is darker than the whole.',
  },
  {
    needs: ['scatter'],
    ask: `@@question choice
Two lasers shine through the same long tube of clean air, one violet and one deep red, equally strong at the start. At the far end you measure both beams. What do you find?
@@option right
The violet beam has lost more of its light.
@@option
The red beam has lost more of its light.
@@option
Both beams have lost the same amount.
@@why
Violet has the shorter wavelength, so air turns more of it aside on the way and less arrives.`,
    hints: [
      'Light that is missing at the end must have gone somewhere on the way.',
      'Ask what sets the two lasers apart, and whether a molecule of air would care.',
      'Put the two wavelengths in order. Then recall which end of that order air disturbs more.',
    ],
    right:
      'Right: you turned a fact about the side of a beam into one about its end. **Air scatters short wavelengths most**, so what leaves the violet beam sideways is missing at the far end.',
    missed:
      'Think of what is lost on the way. **Air scatters short wavelengths most**, and violet is the shorter of the two. Every bit of light that is turned aside is missing from the beam at the far end, so the violet one arrives weaker.',
  },
  {
    needs: ['scatter', 'sky'],
    ask: `@@question open
Far mountains on a clear day look bluish, although close up they are dark green. What puts the blue there?
@@why
A good answer says that sunlight crossing the air between you and the mountain is scattered toward you, and that this scattered light is mostly blue.`,
    hints: [
      'The mountain itself is the same near and far. What is different about the view?',
      'There are kilometers of sunlit air between you and the slope. What does light do in there?',
      'Some of the light you see from that direction never touched the mountain. Which color would it mostly be?',
    ],
    look: /scatter|air|atmosphere|aside/i,
    right:
      'You looked for the light’s last turn, which is the heart of it. The air between you and the slope works like a thin piece of sky: it **scatters blue most**, and some of that **is turned toward you**. The farther the mountain, the more air, and the bluer it looks.',
    missed:
      'The slope is still green. What changed is the air in between. Sunlight crosses it, the air **scatters blue most**, and some of that light **is turned toward you**. So you see the dark mountain through a thin piece of sky, and more distance means more blue.',
  },
  {
    needs: ['mixture', 'sky'],
    ask: `@@question choice
On a planet with air like ours, the star sends out only pure red light. What color is its daytime sky, away from the star?
@@option right
A faint red, since there is no other light to turn aside.
@@option
Blue as here, since air gives the sky its own color.
@@option
Fully black, since red light can never be scattered.
@@why
Air only redirects light that is there. With red alone it still turns a little of it aside, so the sky is a dim red.`,
    hints: [
      'List the light that enters this air before you ask what the air does to it.',
      'Air scatters short waves more, but does that mean long ones are not scattered at all?',
      'What reaches your eye from the empty sky has to be some of the starlight. So which colors are possible?',
    ],
    right:
      'Right. You asked first which light is available. Our sky can be blue because **sunlight is a mixture** with blue in it. Air adds nothing, it only **turns some light toward you**, and here all of that light is red.',
    missed:
      'Start with the light that is available. Our sky is blue only because **sunlight is a mixture** that contains blue. Air makes no color. It **turns some light toward you**, a little of the red too, and here red is all there is. So the sky is a dim red.',
  },
]
// For concepts from other lessons, which an offline script knows nothing about.
const general = (concept: { id: string; title: string; claim: string }): Problem => ({
  needs: [concept.id],
  ask: `@@question open
Think of something you saw or did this week that an idea from your earlier lessons would explain. What was it, and how does the idea explain it?
@@why
A good answer names a real situation and says step by step how the idea accounts for it.`,
  hints: [
    'Start from the situation, not from the idea: what was surprising or useful about it?',
    'Say what would have happened if things worked the other way.',
    'Write one sentence that begins with "because".',
  ],
  right: '',
  missed: `I'm a scripted demo, so I can't judge this one. Compare it yourself with the idea I had in mind, **${concept.title}**: ${concept.claim}\n\nWith a real model, the feedback would speak to what you wrote.`,
})
const practiceEnd = `That is the end of the practice. The ideas you used without a hint come back in a few days, and the others sooner. Trying again after a pause is what makes them last.

This was a scripted demo. With a real model, the problems fit whatever you have learned.`

function practiceScript(l: Stored, session: Session, step: Step): string {
  const mine = (idea: string) =>
    session.targets.findIndex((c) => c.id === idea || (c.id.endsWith(':' + idea) && plan.includes(c.claim)))
  const fitting = exercises.filter((e) => e.needs.every((n) => mine(n) >= 0))
  const covered = new Set(fitting.flatMap((e) => e.needs.map(mine)))
  const set = [...fitting, ...session.targets.filter((_, i) => !covered.has(i)).map(general)]
  const names = (p: Problem) => p.needs.map((n) => 'k' + (mine(n) + 1))
  const asked = problems(l).length
  const pose = () => {
    const next = set[asked % set.length]
    return `@@uses\n${names(next).join(', ')}\n${next.ask}`
  }
  if (step === 'problem') return pose()
  if (step === 'summary') return '@@say\n' + practiceEnd
  const now = set[(asked - 1) % set.length]
  const q = problems(l).at(-1)!
  if (step === 'hint') return '@@say\n' + now.hints[(q.hints?.length ?? 0) % now.hints.length]
  const good = q.verdict ? q.verdict === 'right' : !!now.look?.test(q.answer?.text ?? '')
  const outcome = good ? 'right' : (q.verdict ?? 'partly')
  return [
    ...(q.verdict ? [] : ['@@verdict ' + outcome]),
    '@@outcome',
    ...names(now).map((k) => `${k}: ${outcome}`),
    '@@say',
    good ? now.right : now.missed,
    moreProblems(l) ? pose() : '@@summary\n' + practiceEnd,
  ].join('\n')
}

function script(l: Stored, step: Step): string {
  if (l.practice && step !== 'reply') return practiceScript(l, l.practice, step)
  const judge = unjudged(l)
  // Keyword spotting is all an offline script can do.
  const good = /colou?r|spectr|rainbow|wavelength|mixture/i.test(judge?.answer?.text ?? '')
  const verdict = judge ? `@@verdict ${good ? 'right' : 'partly'}\n` : ''
  const idea = currentIdea(l)
  const part = idea && ideas[idea.id as keyof typeof ideas]
  switch (step) {
    case 'measure':
      if (!questions(l, 'measure').length)
        return `@@title
Why the sky is blue (demo)
@@question choice
You shine a torch across a dark room with perfectly clean air. Standing to the side, can you see the beam itself in mid-air?
@@option right
No, because hardly any of its light turns toward me.
@@option
Yes, because light glows wherever it happens to be.
@@option
Yes, because my eyes reach out and touch the beam.
@@why
You see light only when it enters your eye. A beam seen from the side needs dust or fog to send some of it your way.`
      if (questions(l, 'measure').length < 2)
        return `@@question open
In your own words, what is white sunlight made of?
@@why
A good answer says that it is a mixture of many colors, or wavelengths, of light.`
      return verdict + plan
    case 'plan':
      return verdict + plan
    case 'revise':
      return `@@say
I'm a scripted demo, so I can't change this plan. With a real model, the map would be redrawn around what you asked.
${plan}`
    case 'predict':
      return part!.predict
    case 'teach':
      return part!.teach.concat('\n', part!.check)
    case 'check': {
      if (landing(answered(l)!) === 'no')
        // Two checks take turns, so the same one never comes twice in a row.
        return `@@landed no\n${part!.repair}\n${(l.misses[idea!.id] ?? 0) % 2 ? part!.check : part!.again}`
      const next = nextIdea(l)
      return '@@landed yes\n' + (next ? ideas[next.id as keyof typeof ideas].predict : wrapUp)
    }
    case 'summary':
      return wrapUp
    case 'cards':
      return (l.cards ?? []).map((id) => cards[id as keyof typeof cards]).join('\n')
    case 'reply':
      return `@@say
I'm a scripted demo and can't answer questions of my own. With a real model you can ask anything here, and the lesson waits for you where it is.`
    default:
      throw Error('The demo has no script for this step.')
  }
}

export async function demoTutor(l: Stored, step: Step, signal: AbortSignal, delta: (s: string) => void) {
  const text = script(l, step)
  for (let i = 0; i < text.length; i += 24) {
    await wait(8, undefined, { signal })
    delta(text.slice(i, i + 24))
  }
  return text
}
