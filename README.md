# Daymark

Daymark is a simple monthly habit tracker built with Angular, Node.js, Express, and MongoDB. Visitors can add habits before signing in; signing in unlocks daily completion tracking and saves a user's history to MongoDB.

## Requirements

- Node.js 20.19+ or 22.12+
- npm

## Run locally

Make sure your local MongoDB server is running. The app uses the `daymark` database by default.

```bash
npm install
npm start
```

Open `http://localhost:4200/`. This starts the Angular development server and the API together. Create an account from the **Sign in** button; passwords must be at least 8 characters.

The provided MongoDB connection can be used as-is. To override it in PowerShell:

```powershell
$env:MONGODB_URI = "mongodb://localhost:27017/"
$env:MONGODB_DATABASE = "daymark"
npm start
```

Account registration collects a first and last name. To enable **Continue with Google**, create a Google OAuth client ID for a Web application and add `http://localhost:4200` as an authorized JavaScript origin. Then set the public client ID before starting the app:

```powershell
$env:GOOGLE_CLIENT_ID = "your-client-id.apps.googleusercontent.com"
npm start
```

Google sign-in creates an account for a new verified Google email and links to an existing account with the same verified email. No Google client secret is needed.

Guest habits are kept in the current browser and imported into your account after signing in. Once signed in, each day cycles through done, missed, and not yet; saved entries remain available when you browse other months.
Select a habit name in the first column to edit or delete that habit using the controls above the tracker. Deleting a signed-in habit also removes its saved daily entries.

## Yearly checklist

The “Things I Did This Year” list is shared across users. Sign in with `hengvireak60@gmail.com` to add, edit, or remove activities; other accounts can check off activities but cannot manage the list. Signed-in checklist progress is saved per account, while guest progress is kept in the current browser and merged into the account after sign-in. Users can open a scrapbook-style recap of their checked activities to screenshot and share.

## Build and test

```bash
npm run build
npm test -- --watch=false
```

## Application structure

```text
src/
  app/
    app.ts       Tracker state, authentication flow, and month navigation
    app.html     Tracker and sign-in interface
    app.css      Tracker layout and responsive styles
    app.spec.ts  Tracker and calendar tests
  styles.css     Global styles and Tailwind entry point
  index.html     Document metadata and font setup
server/
  index.cjs      Account, habit, and history API
proxy.conf.json  Local Angular-to-API proxy
public/          Static assets
```

Tailwind is configured through `.postcssrc.json`. The API uses secure password hashing and HttpOnly session cookies.

## Deploy to Vercel

Vercel builds the Angular app from `dist/habit-ledger/browser` and routes `/api/*` requests to the Express API. Before deploying, add these environment variables in the Vercel project settings:

- `MONGODB_URI`: connection string for a hosted MongoDB database
- `MONGODB_DATABASE`: database name (for example, `daymark`)
- `GOOGLE_CLIENT_ID`: optional; set this to enable Google sign-in

Make sure your MongoDB provider allows connections from the deployment and, if Google sign-in is enabled, add your deployed site origin to the Google OAuth client's authorized JavaScript origins.
