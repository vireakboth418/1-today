import { TestBed } from '@angular/core/testing';
import { App } from './app';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('should render the focused monthly tracker', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent).toContain('A little better');
    expect(compiled.querySelector('h2')?.textContent).toContain('Your monthly rhythm');
    expect(compiled.querySelector('.add-habit-form')).toBeTruthy();
  });

  it('should generate leap-year month lengths and advance across a year boundary', () => {
    const app = TestBed.createComponent(App).componentInstance;
    app.activeMonth.set(new Date(2024, 1, 1));
    expect(app.days()).toHaveLength(29);

    app.activeMonth.set(new Date(2024, 11, 1));
    app.changeMonth(1);
    expect(app.monthTitle()).toBe('January 2025');
    expect(app.days()).toHaveLength(31);
  });

  it('should switch between light and dark themes', () => {
    const app = TestBed.createComponent(App).componentInstance;
    expect(app.isDark()).toBe(false);
    app.toggleTheme();
    expect(app.isDark()).toBe(true);
  });

  it('should show only the visitor local date, month, and year', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.localNow.set(new Date(2026, 11, 7, 10, 59));
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.topbar-date')?.textContent).toContain(app.localDateLabel());
    expect(app.localDateLabel()).toContain('7');
    expect(app.localDateLabel()).toContain('2026');
    expect(compiled.querySelector('.local-clock')).toBeNull();
  });

  it('should greet signed-in users by first name, with an email fallback', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    app.user.set({ email: 'alex@example.com', firstName: 'Alex', lastName: 'Smith' });
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.account-greeting')?.textContent).toContain('Hey, Alex');

    app.user.set({ email: 'guest@example.com', firstName: '', lastName: '' });
    fixture.detectChanges();
    expect(compiled.querySelector('.account-greeting')?.textContent).toContain('Hey, guest');
  });

  it('should allow the checklist admin to manage activities and calculate progress', () => {
    const app = TestBed.createComponent(App).componentInstance;
    app.user.set({ email: 'HengVireak60@gmail.com', firstName: 'Heng', lastName: 'Vireak' });
    expect(app.isYearlyChecklistAdmin()).toBe(true);

    app.yearlyActivities.set([
      { id: 'activity-1', name: 'Take a trip' },
      { id: 'activity-2', name: 'Learn something new' },
    ]);
    app.completedActivityIds.set(['activity-1']);
    expect(app.completedActivityCount()).toBe(1);
    expect(app.yearlyChecklistProgress()).toBe(50);
    expect(app.completedYearlyActivities().map((activity) => activity.name)).toEqual(['Take a trip']);
    app.startEditingYearlyActivity('activity-1');
    expect(app.editingYearlyActivityId()).toBe('activity-1');
    app.cancelEditingYearlyActivity();
    expect(app.editingYearlyActivityId()).toBeNull();

    app.user.set({ email: 'someone@example.com', firstName: 'Someone', lastName: 'Else' });
    expect(app.isYearlyChecklistAdmin()).toBe(false);
  });

  it('should ask for first and last names only when creating an account', () => {
    const fixture = TestBed.createComponent(App);
    fixture.componentInstance.openAuth('register');
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('#auth-first-name')).toBeTruthy();
    expect(compiled.querySelector('#auth-last-name')).toBeTruthy();
    expect(compiled.querySelector('#auth-password')?.getAttribute('minlength')).toBe('8');
    expect(compiled.textContent).toContain('Use at least 8 characters.');

    fixture.componentInstance.setAuthMode('login');
    fixture.detectChanges();
    expect(compiled.querySelector('#auth-first-name')).toBeNull();
    expect(compiled.querySelector('#auth-last-name')).toBeNull();
  });

  it('should show a saved status for a habit and day', () => {
    const app = TestBed.createComponent(App).componentInstance;
    const day = new Date(2026, 5, 2);
    app.entries.set({ 'habit-1:2026-06-02': 'done' });
    expect(app.statusFor('habit-1', day)).toBe('done');
    expect(app.statusFor('habit-2', day)).toBe('empty');
  });

  it('should select a habit for the table-level edit and delete controls', () => {
    const app = TestBed.createComponent(App).componentInstance;
    app.habits.set([{ id: 'habit-1', name: 'Read', color: '#b9976b' }]);

    expect(app.selectedHabit()).toBeNull();
    app.selectHabit('habit-1');
    expect(app.selectedHabit()?.name).toBe('Read');
    app.startEditingSelectedHabit();
    expect(app.isEditingSelectedHabit()).toBe(true);

    app.selectHabit('habit-1');
    expect(app.isEditingSelectedHabit()).toBe(false);
  });
});
