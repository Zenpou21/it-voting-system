# Botohan

Contestant voting and elimination app. Static page (GitHub Pages) + Supabase database.

- `index.html` – the whole app (Dashboard, Register, Vote, Reveal, Admin)
- `config.js` – Supabase URL and publishable key (public by design; never put the secret key here)
- `supabase/setup.sql` – run once in Supabase > SQL Editor (running it again erases all Botohan data)

## How a game runs
1. Admin tab: create a PIN, set the rounds (e.g. max 20 → Top 5 → Top 3 → Top 1) and countdown.
2. Register tab (admin device): name + photo → a unique 3-digit voting code.
3. Start Round 1. Contestants open the site on their phones, go to Vote, enter their code, pick one person (never themselves).
4. Close voting (or let the countdown end) → run elimination, or a tie-break round if there is a tie at the cut.
5. Reveal tab shows who survived; repeat until Top 1.
