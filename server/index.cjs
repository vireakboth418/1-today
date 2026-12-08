const crypto = require('node:crypto');
const { promisify } = require('node:util');
const express = require('express');
const { OAuth2Client } = require('google-auth-library');
const { MongoClient, ObjectId } = require('mongodb');

const scrypt = promisify(crypto.scrypt);
const app = express();
const mongoClient = new MongoClient(process.env.MONGODB_URI || 'mongodb://localhost:27017/');
const databaseName = process.env.MONGODB_DATABASE || 'daymark';
const sessionCookie = 'daymark_session';
const sessionLifetime = 30 * 24 * 60 * 60 * 1000;
const yearlyChecklistAdminEmail = 'hengvireak60@gmail.com';
const googleClientId = process.env.GOOGLE_CLIENT_ID || '';
const googleAuthClient = googleClientId ? new OAuth2Client(googleClientId) : null;
const habitColors = ['#b9976b', '#86a897', '#8495b5', '#78a8b7', '#aa8caf', '#c69a7a', '#cb8d91', '#8f9b74'];
let database;
let databaseReady;

async function initializeDatabase() {
  if (!databaseReady) {
    databaseReady = (async () => {
      await mongoClient.connect();
      database = mongoClient.db(databaseName);
      await Promise.all([
        database.collection('users').createIndex({ email: 1 }, { unique: true }),
        database.collection('users').createIndex({ googleId: 1 }, { unique: true, sparse: true }),
        database.collection('sessions').createIndex({ tokenHash: 1 }, { unique: true }),
        database.collection('sessions').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
        database.collection('habits').createIndex({ userId: 1, createdAt: 1 }),
        database.collection('habits').createIndex(
          { userId: 1, clientId: 1 },
          { unique: true, partialFilterExpression: { clientId: { $type: 'string' } } },
        ),
        database.collection('entries').createIndex({ userId: 1, habitId: 1, date: 1 }, { unique: true }),
        database.collection('yearlyActivities').createIndex({ nameKey: 1 }, { unique: true }),
        database.collection('yearlyChecklistEntries').createIndex(
          { userId: 1, activityId: 1 },
          { unique: true },
        ),
      ]);
    })().catch((error) => {
      databaseReady = undefined;
      throw error;
    });
  }
  await databaseReady;
}

app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));
app.use((request, response, next) => {
  if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body)) {
    request.body = {};
  }
  next();
});
app.use('/api', async (request, response, next) => {
  try {
    await initializeDatabase();
    next();
  } catch (error) {
    next(error);
  }
});

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function getSessionToken(request) {
  const cookies = (request.headers.cookie || '').split(';');
  const session = cookies.find((cookie) => cookie.trim().startsWith(`${sessionCookie}=`));
  return session ? session.trim().slice(sessionCookie.length + 1) : null;
}

function setSessionCookie(response, token) {
  response.cookie(sessionCookie, token, {
    httpOnly: true,
    maxAge: sessionLifetime,
    path: '/',
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
  });
}

function clearSessionCookie(response) {
  response.clearCookie(sessionCookie, {
    httpOnly: true,
    path: '/',
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
  });
}

function publicUser(user) {
  return {
    email: user.email,
    firstName: user.firstName || '',
    lastName: user.lastName || '',
  };
}

async function createSession(user, response) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + sessionLifetime);

  await database.collection('sessions').insertOne({
    tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
    userId: user._id,
    expiresAt,
  });
  setSessionCookie(response, token);
}

function withUser(handler) {
  return async (request, response, next) => {
    try {
      const token = getSessionToken(request);
      if (!token || !/^[a-f0-9]{64}$/.test(token)) {
        response.status(401).json({ error: 'Please sign in to continue.' });
        return;
      }

      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      const session = await database.collection('sessions').findOne({
        tokenHash,
        expiresAt: { $gt: new Date() },
      });
      const user = session
        ? await database.collection('users').findOne({ _id: session.userId })
        : null;

      if (!user) {
        response.status(401).json({ error: 'Please sign in to continue.' });
        return;
      }

      request.user = user;
      await handler(request, response);
    } catch (error) {
      next(error);
    }
  };
}

function requireYearlyChecklistAdmin(user) {
  if (typeof user.email !== 'string' || user.email.toLowerCase() !== yearlyChecklistAdminEmail) {
    throw new ApiError(403, 'Only the checklist administrator can manage activities.');
  }
}

function localDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

app.get('/api/session', async (request, response, next) => {
  try {
    const token = getSessionToken(request);
    if (!token || !/^[a-f0-9]{64}$/.test(token)) {
      response.json({ user: null, googleClientId });
      return;
    }

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const session = await database.collection('sessions').findOne({
      tokenHash,
      expiresAt: { $gt: new Date() },
    });
    const user = session
      ? await database.collection('users').findOne({ _id: session.userId })
      : null;
    response.json({
      user: user ? publicUser(user) : null,
      googleClientId,
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/register', async (request, response, next) => {
  try {
    const email = typeof request.body.email === 'string' ? request.body.email.trim().toLowerCase() : '';
    const password = typeof request.body.password === 'string' ? request.body.password : '';
    const firstName = typeof request.body.firstName === 'string' ? request.body.firstName.trim() : '';
    const lastName = typeof request.body.lastName === 'string' ? request.body.lastName.trim() : '';

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      throw new ApiError(400, 'Enter a valid email address.');
    }
    if (!firstName || firstName.length > 60 || !lastName || lastName.length > 60) {
      throw new ApiError(400, 'Enter a first and last name, each 60 characters or fewer.');
    }
    if (password.length < 8 || password.length > 128) {
      throw new ApiError(400, 'Use a password between 8 and 128 characters.');
    }

    const salt = crypto.randomBytes(16);
    const passwordHash = await scrypt(password, salt, 64);
    const user = {
      email,
      firstName,
      lastName,
      passwordSalt: salt.toString('hex'),
      passwordHash: passwordHash.toString('hex'),
      createdAt: new Date(),
    };

    try {
      const result = await database.collection('users').insertOne(user);
      user._id = result.insertedId;
    } catch (error) {
      if (error.code === 11000) {
        throw new ApiError(409, 'An account with this email already exists.');
      }
      throw error;
    }

    await createSession(user, response);
    response.status(201).json({ user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/login', async (request, response, next) => {
  try {
    const email = typeof request.body.email === 'string' ? request.body.email.trim().toLowerCase() : '';
    const password = typeof request.body.password === 'string' ? request.body.password : '';
    const user = await database.collection('users').findOne({ email });

    const salt = user ? Buffer.from(user.passwordSalt, 'hex') : Buffer.alloc(16);
    const passwordHash = await scrypt(password.slice(0, 128), salt, 64);
    const expectedHash = user ? Buffer.from(user.passwordHash, 'hex') : Buffer.alloc(64);
    if (
      !user ||
      password.length > 128 ||
      expectedHash.length !== passwordHash.length ||
      !crypto.timingSafeEqual(expectedHash, passwordHash)
    ) {
      throw new ApiError(401, 'Email or password is incorrect.');
    }

    await createSession(user, response);
    response.json({ user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/google', async (request, response, next) => {
  try {
    if (!googleAuthClient) {
      throw new ApiError(503, 'Google sign-in is not configured.');
    }
    const credential = typeof request.body.credential === 'string' ? request.body.credential : '';
    if (!credential || credential.length > 8192) {
      throw new ApiError(400, 'Google sign-in credential is missing or invalid.');
    }

    let payload;
    try {
      const ticket = await googleAuthClient.verifyIdToken({
        idToken: credential,
        audience: googleClientId,
      });
      payload = ticket.getPayload();
    } catch (error) {
      console.error('Google ID token verification failed.', error);
      throw new ApiError(401, 'Google sign-in could not be verified. Please try again.');
    }

    if (
      !payload ||
      payload.email_verified !== true ||
      typeof payload.email !== 'string' ||
      typeof payload.sub !== 'string'
    ) {
      throw new ApiError(401, 'Google sign-in requires a verified email address.');
    }

    const email = payload.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      throw new ApiError(401, 'Google returned an invalid email address.');
    }

    const users = database.collection('users');
    let userByEmail = await users.findOne({ email });
    let userByGoogleId = await users.findOne({ googleId: payload.sub });
    if (userByEmail && userByGoogleId && !userByEmail._id.equals(userByGoogleId._id)) {
      throw new ApiError(409, 'This Google account conflicts with an existing account.');
    }
    let user = userByGoogleId || userByEmail;

    if (user?.googleId && user.googleId !== payload.sub) {
      throw new ApiError(409, 'This email is already linked to a different Google account.');
    }

    if (!user) {
      user = {
        email,
        firstName: typeof payload.given_name === 'string' ? payload.given_name.trim().slice(0, 60) : '',
        lastName: typeof payload.family_name === 'string' ? payload.family_name.trim().slice(0, 60) : '',
        googleId: payload.sub,
        createdAt: new Date(),
      };
      try {
        const result = await users.insertOne(user);
        user._id = result.insertedId;
      } catch (error) {
        if (error.code !== 11000) {
          throw error;
        }
        userByEmail = await users.findOne({ email });
        userByGoogleId = await users.findOne({ googleId: payload.sub });
        if (userByEmail && userByGoogleId && !userByEmail._id.equals(userByGoogleId._id)) {
          throw new ApiError(409, 'This Google account conflicts with an existing account.');
        }
        user = userByGoogleId || userByEmail;
        if (!user) {
          throw error;
        }
      }
    }

    if (user.googleId && user.googleId !== payload.sub) {
      throw new ApiError(409, 'This email is already linked to a different Google account.');
    }
    if (!user.googleId) {
      const result = await users.updateOne(
        { _id: user._id, googleId: { $exists: false } },
        { $set: { googleId: payload.sub } },
      );
      if (!result.matchedCount) {
        user = await users.findOne({ _id: user._id });
        if (!user || user.googleId !== payload.sub) {
          throw new ApiError(409, 'This email is already linked to a different Google account.');
        }
      } else {
        user.googleId = payload.sub;
      }
    }

    await createSession(user, response);
    response.json({ user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/logout', async (request, response, next) => {
  try {
    const token = getSessionToken(request);
    if (token && /^[a-f0-9]{64}$/.test(token)) {
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      await database.collection('sessions').deleteOne({ tokenHash });
    }
    clearSessionCookie(response);
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.get('/api/tracker', withUser(async (request, response) => {
  const month = typeof request.query.month === 'string' ? request.query.month : '';
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new ApiError(400, 'Choose a valid month.');
  }

  const [year, monthNumber] = month.split('-').map(Number);
  const nextMonthDate = new Date(Date.UTC(year, monthNumber, 1));
  const nextMonth = `${nextMonthDate.toISOString().slice(0, 7)}-01`;
  const monthStart = `${month}-01`;
  const userId = request.user._id;

  const habits = await database.collection('habits')
    .find({ userId })
    .sort({ createdAt: 1, _id: 1 })
    .toArray();
  const entries = await database.collection('entries')
    .find({ userId, date: { $gte: monthStart, $lt: nextMonth } })
    .toArray();

  response.json({
    habits: habits.map((habit) => ({
      id: habit._id.toString(),
      name: habit.name,
      color: habit.color,
      clientId: habit.clientId,
    })),
    entries: entries.map((entry) => ({
      habitId: entry.habitId.toString(),
      date: entry.date,
      status: entry.status,
    })),
  });
}));

app.get('/api/yearly-activities', async (request, response, next) => {
  try {
    const activities = await database.collection('yearlyActivities')
      .find({})
      .sort({ createdAt: 1, _id: 1 })
      .toArray();
    response.json({
      activities: activities.map((activity) => ({
        id: activity._id.toString(),
        name: activity.name,
      })),
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/yearly-activities', withUser(async (request, response) => {
  requireYearlyChecklistAdmin(request.user);

  const name = typeof request.body.name === 'string' ? request.body.name.trim() : '';
  if (!name || name.length > 120) {
    throw new ApiError(400, 'Activity names must be between 1 and 120 characters.');
  }

  const activity = {
    name,
    nameKey: name.toLowerCase(),
    createdAt: new Date(),
  };
  try {
    const result = await database.collection('yearlyActivities').insertOne(activity);
    response.status(201).json({
      activity: { id: result.insertedId.toString(), name: activity.name },
    });
  } catch (error) {
    if (error.code === 11000) {
      throw new ApiError(409, 'That activity has already been added.');
    }
    throw error;
  }
}));

app.patch('/api/yearly-activities/:activityId', withUser(async (request, response) => {
  requireYearlyChecklistAdmin(request.user);
  const { activityId } = request.params;
  const name = typeof request.body.name === 'string' ? request.body.name.trim() : '';
  if (!ObjectId.isValid(activityId)) {
    throw new ApiError(400, 'Choose a valid activity.');
  }
  if (!name || name.length > 120) {
    throw new ApiError(400, 'Activity names must be between 1 and 120 characters.');
  }

  const parsedActivityId = new ObjectId(activityId);
  try {
    const result = await database.collection('yearlyActivities').updateOne(
      { _id: parsedActivityId },
      { $set: { name, nameKey: name.toLowerCase() } },
    );
    if (!result.matchedCount) {
      throw new ApiError(404, 'Activity not found.');
    }
  } catch (error) {
    if (error.code === 11000) {
      throw new ApiError(409, 'That activity has already been added.');
    }
    throw error;
  }

  response.json({ activity: { id: activityId, name } });
}));

app.delete('/api/yearly-activities/:activityId', withUser(async (request, response) => {
  requireYearlyChecklistAdmin(request.user);
  const { activityId } = request.params;
  if (!ObjectId.isValid(activityId)) {
    throw new ApiError(400, 'Choose a valid activity.');
  }

  const parsedActivityId = new ObjectId(activityId);
  const result = await database.collection('yearlyActivities').deleteOne({ _id: parsedActivityId });
  if (!result.deletedCount) {
    throw new ApiError(404, 'Activity not found.');
  }
  await database.collection('yearlyChecklistEntries').deleteMany({ activityId: parsedActivityId });
  response.status(204).end();
}));

app.get('/api/yearly-checklist', withUser(async (request, response) => {
  const entries = await database.collection('yearlyChecklistEntries')
    .find({ userId: request.user._id })
    .toArray();
  response.json({ completedIds: entries.map((entry) => entry.activityId.toString()) });
}));

app.put('/api/yearly-checklist/:activityId', withUser(async (request, response) => {
  const { activityId } = request.params;
  const { completed } = request.body;
  if (!ObjectId.isValid(activityId) || typeof completed !== 'boolean') {
    throw new ApiError(400, 'Choose a valid activity and completion state.');
  }

  const parsedActivityId = new ObjectId(activityId);
  const activity = await database.collection('yearlyActivities').findOne({ _id: parsedActivityId });
  if (!activity) {
    throw new ApiError(404, 'Activity not found.');
  }

  const entryFilter = { userId: request.user._id, activityId: parsedActivityId };
  if (completed) {
    try {
      await database.collection('yearlyChecklistEntries').updateOne(
        entryFilter,
        { $set: { updatedAt: new Date() } },
        { upsert: true },
      );
    } catch (error) {
      if (error.code !== 11000) {
        throw error;
      }
    }
  } else {
    await database.collection('yearlyChecklistEntries').deleteOne(entryFilter);
  }

  response.json({ activityId, completed });
}));

app.delete('/api/yearly-checklist', withUser(async (request, response) => {
  await database.collection('yearlyChecklistEntries').deleteMany({ userId: request.user._id });
  response.status(204).end();
}));

app.post('/api/habits', withUser(async (request, response) => {
  const name = typeof request.body.name === 'string' ? request.body.name.trim() : '';
  const clientId = typeof request.body.clientId === 'string' ? request.body.clientId : '';
  if (!name || name.length > 60) {
    throw new ApiError(400, 'Habit names must be between 1 and 60 characters.');
  }
  if (clientId && !/^[a-zA-Z0-9-]{1,80}$/.test(clientId)) {
    throw new ApiError(400, 'Invalid habit identifier.');
  }

  const habits = database.collection('habits');
  let habit;
  if (clientId) {
    habit = await habits.findOne({ userId: request.user._id, clientId });
  }
  if (!habit) {
    const count = await habits.countDocuments({ userId: request.user._id });
    const newHabit = {
      userId: request.user._id,
      name,
      color: habitColors[count % habitColors.length],
      createdAt: new Date(),
      ...(clientId ? { clientId } : {}),
    };
    try {
      const result = await habits.insertOne(newHabit);
      habit = { ...newHabit, _id: result.insertedId };
    } catch (error) {
      if (error.code !== 11000 || !clientId) {
        throw error;
      }
      habit = await habits.findOne({ userId: request.user._id, clientId });
      if (!habit) {
        throw error;
      }
    }
  }

  response.status(201).json({
    habit: {
      id: habit._id.toString(),
      name: habit.name,
      color: habit.color,
      clientId: habit.clientId,
    },
  });
}));

app.patch('/api/habits/:habitId', withUser(async (request, response) => {
  const { habitId } = request.params;
  const name = typeof request.body.name === 'string' ? request.body.name.trim() : '';
  if (!ObjectId.isValid(habitId)) {
    throw new ApiError(400, 'Choose a valid habit.');
  }
  if (!name || name.length > 60) {
    throw new ApiError(400, 'Habit names must be between 1 and 60 characters.');
  }

  const result = await database.collection('habits').updateOne(
    { _id: new ObjectId(habitId), userId: request.user._id },
    { $set: { name } },
  );
  if (!result.matchedCount) {
    throw new ApiError(404, 'Habit not found.');
  }
  response.json({ habit: { id: habitId, name } });
}));

app.delete('/api/habits/:habitId', withUser(async (request, response) => {
  const { habitId } = request.params;
  if (!ObjectId.isValid(habitId)) {
    throw new ApiError(400, 'Choose a valid habit.');
  }

  const parsedHabitId = new ObjectId(habitId);
  const result = await database.collection('habits').deleteOne({
    _id: parsedHabitId,
    userId: request.user._id,
  });
  if (!result.deletedCount) {
    throw new ApiError(404, 'Habit not found.');
  }
  await database.collection('entries').deleteMany({
    habitId: parsedHabitId,
    userId: request.user._id,
  });
  response.status(204).end();
}));

app.put('/api/habits/:habitId/entries/:date', withUser(async (request, response) => {
  const { habitId, date } = request.params;
  const { status } = request.body;

  if (!ObjectId.isValid(habitId) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new ApiError(400, 'Invalid habit or date.');
  }
  const parsedDate = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsedDate.valueOf()) || parsedDate.toISOString().slice(0, 10) !== date) {
    throw new ApiError(400, 'Invalid date.');
  }
  if (!['done', 'missed', 'empty'].includes(status)) {
    throw new ApiError(400, 'Choose done, missed, or empty.');
  }
  if (date > localDateKey()) {
    throw new ApiError(400, 'Future days cannot be marked yet.');
  }

  const userId = request.user._id;
  const parsedHabitId = new ObjectId(habitId);
  const habit = await database.collection('habits').findOne({ _id: parsedHabitId, userId });
  if (!habit) {
    throw new ApiError(404, 'Habit not found.');
  }

  const entryFilter = { userId, habitId: parsedHabitId, date };
  if (status === 'empty') {
    await database.collection('entries').deleteOne(entryFilter);
  } else {
    await database.collection('entries').updateOne(
      entryFilter,
      { $set: { status, updatedAt: new Date() } },
      { upsert: true },
    );
  }

  response.json({ habitId, date, status });
}));

app.use((error, request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }
  if (error instanceof ApiError) {
    response.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof SyntaxError && 'body' in error) {
    response.status(400).json({ error: 'Request body must be valid JSON.' });
    return;
  }
  console.error(error);
  response.status(500).json({ error: 'Something went wrong. Please try again.' });
});

async function start() {
  await initializeDatabase();

  const port = Number(process.env.PORT || 3001);
  app.listen(port, 'localhost', () => {
    console.log(`Daymark API listening on http://localhost:${port} (database: ${databaseName})`);
  });
}

module.exports = app;

if (require.main === module) {
  start().catch(async (error) => {
    console.error('Could not start Daymark API. Check that MongoDB is running and accessible.', error);
    await mongoClient.close();
    process.exitCode = 1;
  });
}
