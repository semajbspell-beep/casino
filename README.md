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
