# Life mode

Life is Vector's third space, next to Work and Learn. It shows the Today of a private self-care site: suggestions to answer, the plan, weekly goals and what was recorded automatically. The site holds the data. Vector keeps a copy so the view opens at once and works offline, and does background planning jobs for the site.

## Data flow

The site can't reach this PC, so Vector always calls: `POST <site>/api/life/<op>` with JSON and the device key. `src/life/contract.ts` is Vector's copy of the site's contract.

| File | What it does |
| --- | --- |
| `src/life/types.ts` | The contract between the window and the main process. |
| `src/life/service.ts` | `Life`: the connection, the saved Today, unsent changes and the job runner. |
| `src/life/jobs.ts` | The job handlers, by kind. |
| `src/life/diet.ts` | The `diet.menu` job: writes the week's dinners. The site checks them. |
| `src/life/recipes.ts` | `diet.inbox` turns shared text into recipes, `diet.foods` finds foods in USDA's table. The site keeps the numbers. |
| `src/life/social.ts` | `social.rank`: orders the week's events. The site makes the suggestion itself and copes without this. |
| `src/life/LifeUI.tsx` and the other `.tsx` files | The sidebar and screens. `state.tsx` fetches, `time.ts` handles the site's time zone. |

- **Connecting.** Vector makes its own key and asks the site at `/api/life/pair` every few seconds for up to ten minutes. The owner compares a code and taps Allow there. A restart in between goes on with the same request. A key from the site can also be pasted.
- **The key** is stored encrypted with Electron's `safeStorage`. It never goes back to a window and is only sent to the address it was saved with, which must be https (or this PC). Redirects are errors. A paired browser can use Life but not connect or disconnect it.
- **Today** is refreshed when Life opens, when the window gets focus and every minute while it is visible.
- **A status of `unknown` reads "No record".** Never show it as missed or failed.

## Restart rules

Everything is written to SQLite (`life_*` tables) before Vector acts on it, so the app can stop at any moment.

- **Changes** go into `life_outbox`, show at once, and are sent in order. They leave the outbox when the site has answered. A change may be sent twice after a crash, which the site's operations allow.
- **Failures.** Offline and temporary errors are retried after 15 seconds, then less often, up to every 5 minutes. If the site says no, that change is dropped and the reason is shown. If it refuses the key, everything stops until it is connected again; waiting changes are kept.
- **Jobs** run one at a time. An outcome is saved before it is reported. After a restart, saved outcomes go out first and are not run again. A job that was cut off is claimed again; the first claim says `started`, so the site releases it at once.
- **Leases** last 20 minutes. A handler is stopped at 18. If a lease was lost anyway, the result is kept and used if the same job comes back.
- **Quitting** doesn't ask about running jobs, because they resume.

## Add a job

Add a handler to `handlers` in `src/life/jobs.ts`. Vector only claims kinds that have one.

```ts
handlers['diet.week'] = {
  async run(job, { step, infer, call }) {
    const text = await step('draft', () => infer(system, prompt))
    await call('plan', { items: toItems(text, job.id) })
    return { planned: true }
  },
}
```

- Put slow or costly work in `step(name, fn)`. When the job runs again, a finished step returns its saved value (JSON) instead of running.
- A crash between an effect and the end of its step repeats the effect. Build `sourceId` from the job, not from the time or a random number, so the site updates instead of adding.
- For what doesn't fit the site's shared records, `pillar('diet/pantry', input, schema)` posts to the pillar's own `/api/diet/pantry` with the same key and rules.
- Pass `signal` to anything else that takes long.
- Throw an error to fail. The site gets the message and decides whether to offer the job again. Finished steps are kept.
- Check model output against `inputs` in `contract.ts` before sending it.
