# casino

Private play-money casino for friends.

## Setup
1. In Cloudflare, connect this repository to a Worker named `casino`.
2. In the Worker's Settings, under Variables and Secrets, add a secret named `INVITE_CODE`.
3. Open the `workers.dev` address and create an account.

## Run locally
    npm install
    echo 'INVITE_CODE=test' > .dev.vars
    npm run dev

## Tests
    node test/rules.mjs   # rare blackjack cases
    node test/strategy.mjs # the "Book says" prompt
    node test/dice.mjs    # dice rules
    node test/roulette.mjs # roulette bets and payouts
    node test/edge.mjs    # house edge by simulation
    node test/table.mjs   # live hands, needs `npm run dev` running
