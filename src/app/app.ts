import { AfterViewChecked, Component, ElementRef, OnDestroy, OnInit, ViewChild, computed, signal } from '@angular/core';

type DayStatus = 'done' | 'missed' | 'empty';
type AuthMode = 'login' | 'register';

interface Habit {
  id: string;
  name: string;
  color: string;
  clientId?: string;
}

interface HabitDraft {
  clientId: string;
  name: string;
  color: string;
}

interface TrackerResponse {
  habits: Habit[];
  entries: { habitId: string; date: string; status: Exclude<DayStatus, 'empty'> }[];
}

interface YearlyActivity {
  id: string;
  name: string;
}

interface AuthResponse {
  user: AuthUser;
}

interface AuthUser {
  email: string;
  firstName: string;
  lastName: string;
}

interface GoogleCredentialResponse {
  credential: string;
}

interface GoogleIdentityApi {
  initialize(options: {
    client_id: string;
    callback: (response: GoogleCredentialResponse) => void;
  }): void;
  renderButton(
    element: HTMLElement,
    options: { theme: 'outline'; size: 'large'; width: number; text: 'continue_with'; shape: 'rectangular' },
  ): void;
}

declare global {
  interface Window {
    google?: { accounts: { id: GoogleIdentityApi } };
  }
}

const draftStorageKey = 'daymark.pending-habits.v1';
const yearlyChecklistStorageKey = 'daymark.yearly-checklist.v1';
const yearlyChecklistAdminEmail = 'hengvireak60@gmail.com';
const habitColors = ['#b9976b', '#86a897', '#8495b5', '#78a8b7', '#aa8caf', '#c69a7a', '#cb8d91', '#8f9b74'];

@Component({
  selector: 'app-root',
  styleUrl: './app.css',
  templateUrl: './app.html',
})
export class App implements OnInit, AfterViewChecked, OnDestroy {
  @ViewChild('googleButton') private googleButton?: ElementRef<HTMLDivElement>;
  private renderedGoogleButton?: HTMLDivElement;
  private googleScriptPromise?: Promise<void>;
  private clockTimer?: number;

  private readonly visitorLocale = typeof navigator !== 'undefined'
    ? navigator.languages?.[0] || navigator.language || 'en-US'
    : 'en-US';
  readonly activeMonth = signal(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  readonly localNow = signal(new Date());
  readonly isDark = signal(false);
  readonly user = signal<AuthUser | null>(null);
  readonly googleClientId = signal('');
  readonly habits = signal<Habit[]>([]);
  readonly entries = signal<Record<string, Exclude<DayStatus, 'empty'>>>({});
  readonly drafts = signal<HabitDraft[]>([]);
  readonly selectedHabitId = signal<string | null>(null);
  readonly isEditingSelectedHabit = signal(false);
  readonly isSavingHabit = signal(false);
  readonly yearlyActivities = signal<YearlyActivity[]>([]);
  readonly completedActivityIds = signal<string[]>([]);
  readonly editingYearlyActivityId = signal<string | null>(null);
  readonly savingYearlyActivityId = signal<string | null>(null);
  readonly removingYearlyActivityId = signal<string | null>(null);
  readonly showYearlyRecap = signal(true);
  readonly yearlyRecapYear = new Date().getFullYear();
  readonly isLoading = signal(true);
  readonly isLoadingYearlyChecklist = signal(true);
  readonly isSubmitting = signal(false);
  readonly isAddingYearlyActivity = signal(false);
  readonly showAuth = signal(false);
  readonly authMode = signal<AuthMode>('login');
  readonly authMessage = signal('');
  readonly apiError = signal('');
  readonly days = computed(() => {
    const month = this.activeMonth();
    return Array.from(
      { length: new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate() },
      (_, index) => new Date(month.getFullYear(), month.getMonth(), index + 1),
    );
  });
  readonly monthTitle = computed(() =>
    new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(this.activeMonth()),
  );
  readonly localDateLabel = computed(() => new Intl.DateTimeFormat(this.visitorLocale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(this.localNow()));
  readonly habitCount = computed(() => {
    const count = this.habits().length;
    return `${count} ${count === 1 ? 'habit' : 'habits'}`;
  });
  readonly selectedHabit = computed(() =>
    this.habits().find((habit) => habit.id === this.selectedHabitId()) ?? null,
  );
  readonly isYearlyChecklistAdmin = computed(() =>
    this.user()?.email.toLowerCase() === yearlyChecklistAdminEmail,
  );
  readonly completedActivityCount = computed(() => {
    const completed = new Set(this.completedActivityIds());
    return this.yearlyActivities().filter((activity) => completed.has(activity.id)).length;
  });
  readonly completedYearlyActivities = computed(() => {
    const completed = new Set(this.completedActivityIds());
    return this.yearlyActivities().filter((activity) => completed.has(activity.id));
  });
  readonly yearlyChecklistProgress = computed(() => {
    const total = this.yearlyActivities().length;
    return total ? Math.round((this.completedActivityCount() / total) * 100) : 0;
  });

  ngOnInit(): void {
    this.drafts.set(this.readDrafts());
    this.clockTimer = window.setInterval(() => this.localNow.set(new Date()), 1000);
    void this.initialize();
  }

  ngOnDestroy(): void {
    if (this.clockTimer !== undefined) {
      window.clearInterval(this.clockTimer);
    }
  }

  ngAfterViewChecked(): void {
    const container = this.googleButton?.nativeElement;
    const clientId = this.googleClientId();
    if (!container || !clientId || this.renderedGoogleButton === container) {
      return;
    }

    this.renderedGoogleButton = container;
    void this.loadGoogleIdentity()
      .then(() => {
        if (this.googleButton?.nativeElement !== container) {
          return;
        }
        const identity = window.google?.accounts.id;
        if (!identity) {
          throw new Error('Google sign-in could not be initialized. Please try again.');
        }
        identity.initialize({
          client_id: clientId,
          callback: (response) => void this.authenticateWithGoogle(response.credential),
        });
        identity.renderButton(container, {
          theme: 'outline',
          size: 'large',
          width: Math.min(container.clientWidth || 328, 328),
          text: 'continue_with',
          shape: 'rectangular',
        });
      })
      .catch((error: unknown) => this.authMessage.set(this.errorMessage(error)));
  }

  async initialize(): Promise<void> {
    try {
      const result = await this.requestApi<{ user: AuthUser | null; googleClientId: string }>('/api/session');
      this.user.set(result.user);
      this.googleClientId.set(result.googleClientId);
      if (result.user) {
        await this.syncGuestHabits();
        await this.loadTracker();
      } else {
        this.habits.set(this.drafts().map((draft) => ({
          id: draft.clientId,
          name: draft.name,
          color: draft.color,
          clientId: draft.clientId,
        })));
      }
    } catch (error) {
      this.apiError.set(this.errorMessage(error));
      this.habits.set(this.drafts().map((draft) => ({
        id: draft.clientId,
        name: draft.name,
        color: draft.color,
        clientId: draft.clientId,
      })));
    } finally {
      this.isLoading.set(false);
    }

    try {
      await this.loadYearlyChecklist();
    } catch (error) {
      this.apiError.set(this.errorMessage(error));
    } finally {
      this.isLoadingYearlyChecklist.set(false);
    }
  }

  changeMonth(offset: number): void {
    const current = this.activeMonth();
    this.activeMonth.set(new Date(current.getFullYear(), current.getMonth() + offset, 1));
    if (this.user()) {
      void this.loadTracker();
    }
  }

  toggleTheme(): void {
    this.isDark.update((value) => !value);
  }

  weekdayLabel(day: Date): string {
    return new Intl.DateTimeFormat('en-US', { weekday: 'narrow' }).format(day);
  }

  isCurrentDay(day: Date): boolean {
    const today = this.localNow();
    return (
      day.getFullYear() === today.getFullYear() &&
      day.getMonth() === today.getMonth() &&
      day.getDate() === today.getDate()
    );
  }

  isFutureDay(day: Date): boolean {
    const today = this.localNow();
    today.setHours(0, 0, 0, 0);
    return day.getTime() > today.getTime();
  }

  statusFor(habitId: string, day: Date): DayStatus {
    return this.entries()[this.entryKey(habitId, this.dateKey(day))] ?? 'empty';
  }

  selectHabit(habitId: string): void {
    this.selectedHabitId.set(habitId);
    this.isEditingSelectedHabit.set(false);
  }

  startEditingSelectedHabit(): void {
    if (this.selectedHabit()) {
      this.isEditingSelectedHabit.set(true);
    }
  }

  cancelEditingSelectedHabit(): void {
    this.isEditingSelectedHabit.set(false);
  }

  async saveSelectedHabit(event: SubmitEvent, input: HTMLInputElement): Promise<void> {
    event.preventDefault();
    const habit = this.selectedHabit();
    const name = input.value.trim();
    if (!habit) {
      this.apiError.set('Select a habit before editing it.');
      return;
    }
    if (!name || name.length > 60) {
      this.apiError.set('Habit names must be between 1 and 60 characters.');
      return;
    }

    this.apiError.set('');
    this.isSavingHabit.set(true);
    try {
      if (this.user()) {
        await this.requestApi(`/api/habits/${encodeURIComponent(habit.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ name }),
        });
      } else {
        const nextDrafts = this.drafts().map((draft) =>
          draft.clientId === habit.id ? { ...draft, name } : draft,
        );
        if (!nextDrafts.some((draft) => draft.clientId === habit.id)) {
          throw new Error('This guest habit could not be found in browser storage.');
        }
        localStorage.setItem(draftStorageKey, JSON.stringify(nextDrafts));
        this.drafts.set(nextDrafts);
      }

      this.habits.update((habits) => habits.map((item) =>
        item.id === habit.id ? { ...item, name } : item,
      ));
      this.isEditingSelectedHabit.set(false);
    } catch (error) {
      this.apiError.set(this.errorMessage(error));
    } finally {
      this.isSavingHabit.set(false);
    }
  }

  async deleteSelectedHabit(): Promise<void> {
    const habit = this.selectedHabit();
    if (!habit) {
      this.apiError.set('Select a habit before deleting it.');
      return;
    }
    if (!window.confirm(`Delete "${habit.name}" and all of its saved history?`)) {
      return;
    }

    this.apiError.set('');
    this.isSavingHabit.set(true);
    try {
      if (this.user()) {
        await this.requestApi(`/api/habits/${encodeURIComponent(habit.id)}`, {
          method: 'DELETE',
        });
      } else {
        const nextDrafts = this.drafts().filter((draft) => draft.clientId !== habit.id);
        localStorage.setItem(draftStorageKey, JSON.stringify(nextDrafts));
        this.drafts.set(nextDrafts);
      }

      this.habits.update((habits) => habits.filter((item) => item.id !== habit.id));
      this.entries.update((entries) => Object.fromEntries(
        Object.entries(entries).filter(([key]) => !key.startsWith(`${habit.id}:`)),
      ));
      this.selectedHabitId.set(null);
      this.isEditingSelectedHabit.set(false);
    } catch (error) {
      this.apiError.set(this.errorMessage(error));
    } finally {
      this.isSavingHabit.set(false);
    }
  }

  isYearlyActivityCompleted(activityId: string): boolean {
    return this.completedActivityIds().includes(activityId);
  }

  async setYearlyActivityCompleted(activityId: string, completed: boolean): Promise<void> {
    this.apiError.set('');
    if (!this.user()) {
      const current = new Set(this.completedActivityIds());
      if (completed) {
        current.add(activityId);
      } else {
        current.delete(activityId);
      }
      const next = [...current];
      try {
        localStorage.setItem(yearlyChecklistStorageKey, JSON.stringify(next));
        this.completedActivityIds.set(next);
      } catch {
        this.apiError.set('Your checklist could not be saved in this browser.');
      }
      return;
    }

    try {
      await this.requestApi(`/api/yearly-checklist/${encodeURIComponent(activityId)}`, {
        method: 'PUT',
        body: JSON.stringify({ completed }),
      });
      this.completedActivityIds.update((ids) => completed
        ? [...new Set([...ids, activityId])]
        : ids.filter((id) => id !== activityId));
    } catch (error) {
      this.apiError.set(this.errorMessage(error));
    }
  }

  async addYearlyActivity(event: SubmitEvent, input: HTMLInputElement): Promise<void> {
    event.preventDefault();
    const name = input.value.trim();
    if (!name || name.length > 120) {
      this.apiError.set('Activity names must be between 1 and 120 characters.');
      return;
    }

    this.apiError.set('');
    this.isAddingYearlyActivity.set(true);
    try {
      const result = await this.requestApi<{ activity: YearlyActivity }>('/api/yearly-activities', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
      this.yearlyActivities.update((activities) => [...activities, result.activity]);
      input.value = '';
    } catch (error) {
      this.apiError.set(this.errorMessage(error));
    } finally {
      this.isAddingYearlyActivity.set(false);
    }
  }

  startEditingYearlyActivity(activityId: string): void {
    this.editingYearlyActivityId.set(activityId);
  }

  cancelEditingYearlyActivity(): void {
    this.editingYearlyActivityId.set(null);
  }

  async saveYearlyActivity(event: SubmitEvent, activityId: string, input: HTMLInputElement): Promise<void> {
    event.preventDefault();
    const name = input.value.trim();
    if (!name || name.length > 120) {
      this.apiError.set('Activity names must be between 1 and 120 characters.');
      return;
    }

    this.apiError.set('');
    this.savingYearlyActivityId.set(activityId);
    try {
      const result = await this.requestApi<{ activity: YearlyActivity }>(
        `/api/yearly-activities/${encodeURIComponent(activityId)}`,
        { method: 'PATCH', body: JSON.stringify({ name }) },
      );
      this.yearlyActivities.update((activities) => activities.map((activity) =>
        activity.id === activityId ? result.activity : activity,
      ));
      this.editingYearlyActivityId.set(null);
    } catch (error) {
      this.apiError.set(this.errorMessage(error));
    } finally {
      this.savingYearlyActivityId.set(null);
    }
  }

  async removeYearlyActivity(activityId: string, name: string): Promise<void> {
    if (!window.confirm(`Remove "${name}" from everyone's checklist? Their checkmarks for it will also be removed.`)) {
      return;
    }

    this.apiError.set('');
    this.removingYearlyActivityId.set(activityId);
    try {
      await this.requestApi(`/api/yearly-activities/${encodeURIComponent(activityId)}`, {
        method: 'DELETE',
      });
      this.yearlyActivities.update((activities) => activities.filter((activity) => activity.id !== activityId));
      this.completedActivityIds.update((ids) => ids.filter((id) => id !== activityId));
      if (this.editingYearlyActivityId() === activityId) {
        this.editingYearlyActivityId.set(null);
      }
    } catch (error) {
      this.apiError.set(this.errorMessage(error));
    } finally {
      this.removingYearlyActivityId.set(null);
    }
  }

  toggleYearlyRecap(): void {
    this.showYearlyRecap.update((show) => !show);
  }

  async resetYearlyChecklist(): Promise<void> {
    if (!window.confirm('Reset your checklist progress? This will uncheck every activity.')) {
      return;
    }

    this.apiError.set('');
    try {
      if (this.user()) {
        await this.requestApi('/api/yearly-checklist', { method: 'DELETE' });
      } else {
        localStorage.removeItem(yearlyChecklistStorageKey);
      }
      this.completedActivityIds.set([]);
    } catch (error) {
      this.apiError.set(this.errorMessage(error));
    }
  }

  greetingName(user: AuthUser): string {
    return user.firstName.trim() || user.email.split('@', 1)[0] || user.email;
  }

  openAuth(mode: AuthMode = 'login'): void {
    this.authMode.set(mode);
    this.authMessage.set('');
    this.showAuth.set(true);
  }

  closeAuth(): void {
    this.showAuth.set(false);
    this.authMessage.set('');
  }

  setAuthMode(mode: AuthMode): void {
    this.authMode.set(mode);
    this.authMessage.set('');
  }

  async submitAuth(event: SubmitEvent, form: HTMLFormElement): Promise<void> {
    event.preventDefault();
    this.authMessage.set('');
    this.isSubmitting.set(true);

    try {
      const formData = new FormData(form);
      const endpoint = this.authMode() === 'register' ? '/api/auth/register' : '/api/auth/login';
      const body: { email: string; password: string; firstName?: string; lastName?: string } = {
        email: String(formData.get('email') ?? ''),
        password: String(formData.get('password') ?? ''),
      };
      if (this.authMode() === 'register') {
        body.firstName = String(formData.get('firstName') ?? '');
        body.lastName = String(formData.get('lastName') ?? '');
      }
      const result = await this.requestApi<AuthResponse>(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      await this.completeSignIn(result);
    } catch (error) {
      if (this.user()) {
        this.apiError.set(this.errorMessage(error));
      } else {
        this.authMessage.set(this.errorMessage(error));
      }
    } finally {
      this.isSubmitting.set(false);
    }
  }

  async addHabit(event: SubmitEvent, input: HTMLInputElement): Promise<void> {
    event.preventDefault();
    const trimmedName = input.value.trim();
    if (!trimmedName || trimmedName.length > 60) {
      this.apiError.set('Habit names must be between 1 and 60 characters.');
      return;
    }

    this.apiError.set('');
    if (!this.user()) {
      const draft: HabitDraft = {
        clientId: crypto.randomUUID(),
        name: trimmedName,
        color: habitColors[this.habits().length % habitColors.length],
      };
      const nextDrafts = [...this.drafts(), draft];
      try {
        localStorage.setItem(draftStorageKey, JSON.stringify(nextDrafts));
        this.drafts.set(nextDrafts);
        this.habits.update((habits) => [...habits, {
          id: draft.clientId,
          name: draft.name,
          color: draft.color,
          clientId: draft.clientId,
        }]);
        input.value = '';
      } catch {
        this.apiError.set('This browser could not save your new habit. Check your storage settings and try again.');
      }
      return;
    }

    try {
      await this.requestApi('/api/habits', {
        method: 'POST',
        body: JSON.stringify({ name: trimmedName }),
      });
      input.value = '';
      await this.loadTracker();
    } catch (error) {
      this.apiError.set(this.errorMessage(error));
    }
  }

  async toggleStatus(habit: Habit, day: Date): Promise<void> {
    if (!this.user()) {
      this.openAuth();
      return;
    }
    if (this.isFutureDay(day)) {
      return;
    }

    const date = this.dateKey(day);
    const current = this.statusFor(habit.id, day);
    const next: DayStatus = current === 'empty' ? 'done' : current === 'done' ? 'missed' : 'empty';
    this.apiError.set('');

    try {
      await this.requestApi(`/api/habits/${encodeURIComponent(habit.id)}/entries/${date}`, {
        method: 'PUT',
        body: JSON.stringify({ status: next }),
      });
      const key = this.entryKey(habit.id, date);
      this.entries.update((entries) => {
        const updated = { ...entries };
        if (next === 'empty') {
          delete updated[key];
        } else {
          updated[key] = next;
        }
        return updated;
      });
    } catch (error) {
      this.apiError.set(this.errorMessage(error));
    }
  }

  async logout(): Promise<void> {
    try {
      await this.requestApi('/api/auth/logout', { method: 'POST' });
      this.user.set(null);
      this.entries.set({});
      this.selectedHabitId.set(null);
      this.isEditingSelectedHabit.set(false);
      this.completedActivityIds.set(this.readGuestYearlyActivityIds());
      this.habits.set(this.drafts().map((draft) => ({
        id: draft.clientId,
        name: draft.name,
        color: draft.color,
        clientId: draft.clientId,
      })));
      this.apiError.set('');
    } catch (error) {
      this.apiError.set(this.errorMessage(error));
    }
  }

  private async loadTracker(): Promise<void> {
    const month = this.activeMonth();
    const monthKey = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`;
    const result = await this.requestApi<TrackerResponse>(`/api/tracker?month=${monthKey}`);
    this.habits.set(result.habits);
    if (this.selectedHabitId() && !result.habits.some((habit) => habit.id === this.selectedHabitId())) {
      this.selectedHabitId.set(null);
      this.isEditingSelectedHabit.set(false);
    }
    this.entries.set(Object.fromEntries(
      result.entries.map((entry) => [this.entryKey(entry.habitId, entry.date), entry.status]),
    ));
  }

  private async loadYearlyChecklist(): Promise<void> {
    const result = await this.requestApi<{ activities: YearlyActivity[] }>('/api/yearly-activities');
    this.yearlyActivities.set(result.activities);
    const guestIds = this.readGuestYearlyActivityIds();

    if (!this.user()) {
      this.completedActivityIds.set(guestIds);
      return;
    }

    const saved = await this.requestApi<{ completedIds: string[] }>('/api/yearly-checklist');
    const availableIds = new Set(result.activities.map((activity) => activity.id));
    const guestIdsToSync = guestIds.filter((id) => availableIds.has(id) && !saved.completedIds.includes(id));
    for (const activityId of guestIdsToSync) {
      await this.requestApi(`/api/yearly-checklist/${encodeURIComponent(activityId)}`, {
        method: 'PUT',
        body: JSON.stringify({ completed: true }),
      });
    }
    this.completedActivityIds.set([...new Set([...saved.completedIds, ...guestIdsToSync])]);
    if (guestIds.length) {
      localStorage.removeItem(yearlyChecklistStorageKey);
    }
  }

  private async authenticateWithGoogle(credential: string): Promise<void> {
    this.authMessage.set('');
    this.isSubmitting.set(true);
    try {
      const result = await this.requestApi<AuthResponse>('/api/auth/google', {
        method: 'POST',
        body: JSON.stringify({ credential }),
      });
      await this.completeSignIn(result);
    } catch (error) {
      this.authMessage.set(this.errorMessage(error));
    } finally {
      this.isSubmitting.set(false);
    }
  }

  private async completeSignIn(result: AuthResponse): Promise<void> {
    this.user.set(result.user);
    this.showAuth.set(false);
    this.apiError.set('');
    await this.syncGuestHabits();
    await this.loadTracker();
    await this.loadYearlyChecklist();
  }

  private loadGoogleIdentity(): Promise<void> {
    if (window.google?.accounts.id) {
      return Promise.resolve();
    }
    if (this.googleScriptPromise) {
      return this.googleScriptPromise;
    }

    this.googleScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('Google sign-in could not load. Check your internet connection.'));
      document.head.appendChild(script);
    });
    return this.googleScriptPromise;
  }

  private async syncGuestHabits(): Promise<void> {
    for (const draft of this.drafts()) {
      const result = await this.requestApi<{ habit: Habit }>('/api/habits', {
        method: 'POST',
        body: JSON.stringify({ name: draft.name, clientId: draft.clientId }),
      });
      this.drafts.update((drafts) => drafts.filter((item) => item.clientId !== draft.clientId));
      localStorage.setItem(draftStorageKey, JSON.stringify(this.drafts()));
      this.habits.update((habits) => habits.some((habit) => habit.id === result.habit.id)
        ? habits
        : [...habits, result.habit]);
    }
  }

  private readDrafts(): HabitDraft[] {
    const stored = localStorage.getItem(draftStorageKey);
    if (!stored) {
      return [];
    }
    try {
      const parsed: unknown = JSON.parse(stored);
      if (!Array.isArray(parsed)) {
        throw new Error('Stored guest habits are not a list.');
      }
      return parsed.filter((item): item is HabitDraft =>
        typeof item?.clientId === 'string' &&
        typeof item?.name === 'string' &&
        typeof item?.color === 'string',
      );
    } catch {
      this.apiError.set('Saved guest habits could not be read. Clear this browser’s site data to start fresh.');
      return [];
    }
  }

  private readGuestYearlyActivityIds(): string[] {
    try {
      const stored = localStorage.getItem(yearlyChecklistStorageKey);
      if (!stored) {
        return [];
      }
      const parsed: unknown = JSON.parse(stored);
      if (!Array.isArray(parsed)) {
        throw new Error('Saved checklist progress is not a list.');
      }
      return parsed.filter((id): id is string => typeof id === 'string');
    } catch {
      this.apiError.set('Saved checklist progress could not be read. Clear this browser’s site data to start fresh.');
      return [];
    }
  }

  private async requestApi<T>(path: string, options: RequestInit = {}): Promise<T> {
    const response = await fetch(path, {
      ...options,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
    });
    const responseText = await response.text();
    let body: unknown = null;
    if (responseText) {
      try {
        body = JSON.parse(responseText);
      } catch {
        throw new Error('The server returned an invalid response.');
      }
    }
    if (!response.ok) {
      const message = typeof body === 'object' && body !== null && 'error' in body
        ? String(body.error)
        : 'The request could not be completed.';
      throw new Error(message);
    }
    return body as T;
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
  }

  private dateKey(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  private entryKey(habitId: string, date: string): string {
    return `${habitId}:${date}`;
  }
}
