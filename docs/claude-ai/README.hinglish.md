# claude.ai mein Masq flows banana

[English](README.md)

claude.ai par Claude Masq flows JSON mein likh sakta hai, jo aap Masq mein laate ho. Iska kharcha aapke claude.ai plan ke alawa kuch nahi, API key ki zaroorat nahi. Bas ek baat: woh aapke profiles ke browsers nahi dekh sakta aur kuch test nahi kar sakta, isliye jo likhta hai use pehla draft samjho. (Masq ki apni AI chat, Flows → **New Flow with AI**, page dekh kar banate-banate test karti hai, par woh aapki API key use karti hai.)

## Is folder mein kya hai

| File | Kis kaam ki |
|---|---|
| [PROJECT_INSTRUCTIONS.md](PROJECT_INSTRUCTIONS.md) | Claude ko kaise kaam karna hai. claude.ai project ke instructions mein paste karo. |
| [MASQ_FLOW_REFERENCE.md](MASQ_FLOW_REFERENCE.md) | Har action (112), har field uske choices aur default ke saath, flow format, tips, aur 3 example flows. Project mein upload karo. Aapke liye bhi reference hai. |
| [examples/](examples/) | Teeno example flows files ki tarah, jaise hain waise Masq mein import karne ke liye. Teeno Masq mein chala kar dekhe gaye, aur chale. |

Instructions aur reference English mein hi rehte hain (woh Claude ke liye hain); aap Claude se Hinglish mein baat kar sakte ho.

## Ek baar set up karo (5 minute)

1. claude.ai kholo, phir **Projects → Create project**. Naam rakho *Masq flows*.
2. **Set project instructions**: `PROJECT_INSTRUCTIONS.md` poora paste karo.
3. **Add files** (project knowledge): `MASQ_FLOW_REFERENCE.md` upload karo.
4. Har flow chat isi project mein shuru karo. Chat ke tools mein **web search** on karo, taaki Claude site khol kar uske asli buttons aur fields padh sake.

## Flow banana

1. Project ki chat mein batao kya chahiye, jaise kisi insaan ko batate.
2. Claude JSON ka ek block deta hai.
3. Use Masq mein lao:
   - **Poora flow** (`{"masq": "flows"` se shuru): `kuch-bhi.masqflow.json` naam se save karo (ya Claude ki banayi file download karo), phir **Flows → Import…**.
   - **Sirf kuch steps** (`[` se shuru): copy karo, Masq mein apna flow kholo, jis step ke baad jaane hain us par click karo, aur **⌘V** dabao.
4. Flow kholo. Claude ne jo variables bataye unhe bharo. Element dhoondhne wale har step par, koi profile khula rakh kar, **Test** dabao. Phir **Run** dabao: Masq pehle flow check karta hai aur har problem dikhata hai.
5. Koi step galat ho to haath se theek karo, ya flow kholo, upar **AI** dabao aur Masq ki AI se theek karwao (isme aapki API key lagti hai).

### Import se pehle check karo (optional)

Yeh batata hai ki Masq har step padh payega ya nahi, un galtiyon samet jo Masq chupchaap chhod deta: banaya hua action, galat spelling wala field, aisa choice jo hai hi nahi, khaali required field.

```sh
node --experimental-strip-types scripts/claude-ai/check.ts ~/Downloads/my-flow.masqflow.json
node --experimental-strip-types scripts/claude-ai/check.ts      # jo copy kiya hai use check karta hai
```

`✗` wali lines galtiyan hain. Unhe Claude ko wapas paste karo, woh theek kar dega. `!` wali lines notes hain (koi value bharni hai, koi picture leni hai).

## claude.ai test karne ke demo prompts

Sab public practice sites use karte hain jo automation testing ke liye hi bani hain, isliye chalana safe hai. Har ek ka sahi jawaab pata hai, aur har ek ke liye maine Masq mein flow bana kar check kiya ki woh sahi jawaab deta hai. Prompt project ki nayi chat mein paste karo, Claude jo de woh import karo, kisi bhi profile par chalao, aur result milao. Prompts English mein hain, par Hinglish mein likhoge to bhi chalega.

**1. Yahan se shuru: kuch load hone ka wait** (aasaan)

> Make a Masq flow: open https://the-internet.herokuapp.com/dynamic_loading/2, press the Start button, wait until the loading finishes and the text appears, and give me that text as an output.

Sahi jawaab: output `Hello World!` hai. Test hota hai: click, element ka wait (fixed time nahi), text padhna aur outputs.

**2. Paste karne wale steps** (aasaan)

> Give me steps to paste into a flow I already have: accept the cookie banner if there is one, scroll slowly to the bottom of the page, wait 2 to 4 seconds like a person, then take a screenshot of the page.

Sahi jawaab: steps ki JSON list (`[` se shuru): `consent`, `scroll` (`"mode": "bottom"`), `wait` (`"seconds": "2-4"`) aur `screenshot`, jo checker pass kare. ⌘V se paste karo.

**3. Dropdown aur checkboxes** (medium)

> Make a Masq flow: on https://the-internet.herokuapp.com/dropdown choose "Option 2". Then go to https://the-internet.herokuapp.com/checkboxes and make sure both checkboxes are ticked. Don't untick one that is already ticked. Give me the dropdown's value and how many boxes are ticked as outputs.

Sahi jawaab: dropdown value `2` aur `2` boxes ticked. Doosra box pehle se ticked hota hai, isliye jo flow bas dono par click kare uske end mein sirf 1 ticked bachta hai. Test hota hai: `select`, `checked` operator wala `if`, `read_value` aur `count`.

**4. Hover par dikhne wala text** (mushkil)

> Make a Masq flow: on https://the-internet.herokuapp.com/hovers there are three user pictures. Hover over each one and collect the name that appears under it. Give me the names as a list output.

Sahi jawaab: `["name: user1", "name: user2", "name: user3"]`. Naam hover karne tak chhupe rehte hain, isliye bina hover kiye padhne par khaali text milta hai. Test hota hai: elements par loop, hover, aur badhti hui list.

**5. Sign in, phir har page** (sabse mushkil)

> Make a Masq flow: sign in at https://quotes.toscrape.com/login with username "demo" and password "demo123" (the site accepts any), check the sign-in worked, then open the quotes tagged "love" and collect every quote's text and author from every page. Give me the list as an output, and fail with a clear message if none are found.

Sahi jawaab: 2 pages par 14 quotes, pehla André Gide ka. Password `secret` variable mein hona chahiye (step mein nahi), aur sign-in **Logout** link ka wait karke check hona chahiye. Ek trap hai: is page par **Password** label asal mein username field ki taraf point karta hai, isliye jo target sirf `Password` label use kare woh password galat box mein type karta hai. Achha jawaab HTML padhta hai (ya aapse maangta hai) aur `#password` target karta hai.

### Achha jawaab kaisa dikhta hai

- Sirf reference ke action types aur fields: checker koi `✗` nahi dikhata.
- Elements ya text ka wait karta hai, lambe fixed waits nahi.
- Targets mein fallback, jaise `{"by": [{"label": "Username"}, {"css": "#username"}], "name": "Username field"}`.
- Result `outputs` mein, aur kuch na mile to saaf message ke saath fail.
- Batata hai kaunse targets andaaze the aur kya bharna hai.

## Jab Masq badle

Reference Masq ki apni action list se banta hai. Actions jud ya badal jaayein to dobara banao aur nayi file project mein purani ki jagah upload karo:

```sh
node --experimental-strip-types scripts/claude-ai/make-reference.ts
```

Yeh pehle example flows check karta hai, aur koi pass na ho to ruk jaata hai.
