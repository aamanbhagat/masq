# Ready-made persona library

Makes the persona packs Masq ships (`desktop/src/kit/personaLibrary.json`), offered under **Ready-made** when someone
makes a new persona, with no API key needed. They are made once, here, with the app's own persona prompt, and then
the warm-up uses them like any other pack (offline, through the same safety filters).

It costs real money on your Claude key (Masq's Settings → AI, or `MASQ_EVAL_KEY`): about $0.40 for the people and
about $4 for 160 packs through the Batch API (half price).

```sh
cd scripts/persona-library
../../desktop/node_modules/.bin/esbuild prompt.ts --bundle --platform=node --format=esm --outfile=work/prompt.mjs
LIBRARY_HERE=$PWD node work/prompt.mjs        # the app's prompt, schema and today's date → work/prompt.json
python batch.py briefs                          # 5 ordinary, varied people per country in countries.json
python batch.py submit                          # one batch: a pack for each person
python batch.py fetch                           # waits (usually under an hour), then work/results.jsonl
../../desktop/node_modules/.bin/esbuild finish.ts --bundle --platform=node --format=esm --outfile=work/finish.mjs
LIBRARY_HERE=$PWD node work/finish.mjs          # tidy, DNS-check sites, safety words → personaLibrary.json
```

`python` needs the `anthropic` package. `finish` drops sites that don't resolve, and leaves out a pack that fails the
app's own check (`personaProblem`) or has a word the warm-up rules forbid (gambling, adult, weapons, piracy…). Read
what it prints and look through a few packs before committing the library. Make it again once a year or so: the
searches name the year they were made in.
