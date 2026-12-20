# Where to host the CRM server

Status on 2026-12-20: proposed. Nothing has been created or bought.

Put Twenty on Fly.io, in Ashburn beside the climbOS runner, on one machine with 4 GB of memory. It should cost about $28 a month. Two teams fit on it, and a second team adds no fixed cost.

## What Twenty needs

Measured on a Mac with Twenty commit `e9f8331a` in production mode, each Node program limited to a 768 MB heap, while adding 15,000 made-up people in 11 seconds (much faster than climbOS writes):

| Part | Idle | Busiest reading |
|---|---|---|
| Server | 792 MB | 978 MB |
| Worker | 766 MB | 908 MB |
| Postgres | 71 MB | 566 MB |
| Redis | 200 MB, mostly old jobs | 200 MB |
| Together | 1.8 GB | 2.7 GB |

No call failed, and a page of people still opened in 95 ms (640 ms at worst). The database was 189 MB on disk. Readings were 15 seconds apart, so a short peak may be higher. Linux on Fly will differ somewhat, and its shared processors are slower than the Mac's.

## Prices compared

Checked on the companies' own pages on 2026-12-20, without tax.

| Choice | A month | Why or why not |
|---|---|---|
| **Fly, one machine** | **about $28** | Same account, region and tools as the runner |
| Fly, with their managed Postgres | about $69 | Safer database, for more than twice the price |
| Railway | about $25 to $30, by use | No saving, and another account |
| Render | $79 and up | Four separate services |
| Hetzner, Ashburn, 8 GB | about €53 with backups | Dearer, and we would maintain the operating system |
| Hetzner, Europe, 8 GB | about €11 with backups | Sold out when checked, far from the runner, and the same upkeep |
| Twenty's own cloud | from $9 a person for each workspace | 50 calls a minute, 100 on the $39 plan. climbOS needs far more, and at 100 an import crawls |

The Fly price: a `shared-cpu-4x` machine with 4 GB is $26.76 (worked out from Fly's published $2.19 base and $6 for each extra GB, because their page doesn't list this size), plus $1.50 for a 10 GB disk. Daily disk snapshots are free up to 10 GB. Traffic is $0.02 a GB. Hourly backups should fit in Cloudflare R2's free 10 GB.

## How it would run

- One Fly app with one machine and one disk. The image starts from Twenty's published one, unchanged, and adds Postgres, Redis, a small front door and a script that starts them all. Fly can run a Compose file, but it ignores the file's volumes, so one image is simpler.
- climbOS runs on Convex, which has to reach Twenty over the internet. The front door lets through only `/graphql` and `/metadata`, and only with one of climbOS's own keys. Twenty's own screens and sign-in stay closed to the public; staff reach them through a private tunnel.
- Every hour, a database copy goes to a private R2 bucket, kept for 14 days, as well as Fly's daily snapshots. Try a restore before real records go in.
- `ENCRYPTION_KEY` and `APP_SECRET` are kept outside Fly too. Without them a restored copy can't read its saved secrets.
- Settings as in [apps/crm/README.md](../apps/crm/README.md), with `IS_WORKSPACE_CREATION_LIMITED_TO_SERVER_ADMINS=true` once the workspaces exist.
- Pin an exact Twenty version. The tested commit is 49 commits after v2.74.0, so run `packages/crm`'s checks against the pinned version before connecting climbOS.

## What you accept

- A Fly disk lives on one physical server, and Fly advises against relying on a single one. If that server dies, the CRM is down until we restore it, and up to an hour of changes can be lost. The rest of climbOS keeps running.
- An update takes the CRM offline for a few minutes.
- A shared processor slows down after long heavy work. It may happen during a 50,000-person import. If it bothers people, a `performance-2x` machine with 4 GB costs $66 in place of $26.76, and switching takes one restart.

Move to managed Postgres when losing an hour of records would really hurt.

## Order of work

1. Build the image, put it on Fly, and check memory there.
2. Run the CRM checks and a 50,000-person import against it with made-up people, then erase them.
3. Restore an hourly copy on a second machine, then delete that machine.
4. Make the first team's workspace and key, and connect it in Settings, CRM once the platform's backend and website are live.

## Sources

[Fly prices](https://docs.fly.io/about/pricing) · [Fly Postgres](https://docs.fly.io/mpg) · [Fly disks](https://docs.fly.io/volumes/overview) · [Fly processors](https://docs.fly.io/machines/cpu-performance) · [Fly and Compose](https://docs.fly.io/machines/guides-examples/multi-container-machines) · [Hetzner, general](https://www.hetzner.com/cloud/general-purpose/) · [Hetzner, low cost](https://www.hetzner.com/cloud/cost-optimized/) · [Hetzner backups](https://docs.hetzner.com/cloud/billing/faq/) · [Render](https://render.com/pricing) · [Railway](https://railway.com/pricing) · [Twenty](https://twenty.com/pricing) · [R2](https://developers.cloudflare.com/r2/pricing/)
