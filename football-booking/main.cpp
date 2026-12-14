// Football Pitch Booking System
#include <iostream>
#include <string>
using namespace std;

const int MAX_USERS = 100, MAX_BOOKINGS = 500;
const int OPEN_HOUR = 16, CLOSE_HOUR = 24, PRICE = 200;

string userName[MAX_USERS], userPass[MAX_USERS], userPhone[MAX_USERS];
int bookDate[MAX_BOOKINGS], bookHour[MAX_BOOKINGS], bookUser[MAX_BOOKINGS];
int userCount = 0, bookCount = 0;

int readInt(string msg) {
    string s; cout << msg; cin >> s;
    int num = 0;
    for (int i = 0; i < (int)s.length(); i++) {
        if (s[i] < '0' || s[i] > '9' || num > 100000) return -1;
        num = num * 10 + (s[i] - '0');
    }
    return num;
}

int findUser(string name) {
    for (int i = 0; i < userCount; i++) if (userName[i] == name) return i;
    return -1;
}
int findBooking(int date, int hour) {
    for (int i = 0; i < bookCount; i++) if (bookDate[i] == date && bookHour[i] == hour) return i;
    return -1;
}
void printDate(int d) { cout << d % 100 << "/" << (d / 100) % 100 << "/" << d / 10000; }
void printHour(int h) { cout << h << ":00 - " << (h + 1) % 24 << ":00"; }

int readDate() {
    int d = readInt("Day: "), m = readInt("Month: "), y = readInt("Year: "), maxD = 31;
    if (m == 4 || m == 6 || m == 9 || m == 11) maxD = 30;
    else if (m == 2) maxD = (y % 4 == 0) ? 29 : 28;
    if (y < 2026 || y > 2030 || m < 1 || m > 12 || d < 1 || d > maxD) {
        cout << "Invalid date.\n"; return -1;
    }
    return y * 10000 + m * 100 + d;
}

void showSchedule(int date) {
    cout << "\n--- Schedule for "; printDate(date); cout << " (" << PRICE << " EGP/hr) ---\n";
    for (int h = OPEN_HOUR; h < CLOSE_HOUR; h++) {
        cout << h << ") "; printHour(h);
        cout << (findBooking(date, h) != -1 ? "  [Booked]\n" : "  [Available]\n");
    }
}

void bookSlot(int me) {
    int date = readDate(); if (date == -1) return;
    while (true) {
        showSchedule(date);
        int h = readInt("Choose hour (0 to go back): ");
        if (h == 0) return;
        if (h < OPEN_HOUR || h >= CLOSE_HOUR) cout << "Outside pitch hours (16-23).\n";
        else if (findBooking(date, h) != -1) cout << "Hour already booked, pick another.\n";
        else if (bookCount >= MAX_BOOKINGS) { cout << "Booking storage is full.\n"; return; }
        else {
            bookDate[bookCount] = date; bookHour[bookCount] = h; bookUser[bookCount++] = me;
            cout << "Booked! Amount due: " << PRICE << " EGP.\n"; return;
        }
    }
}

int myBookings(int me) {
    int count = 0; cout << "\n--- My Bookings ---\n";
    for (int i = 0; i < bookCount; i++) if (bookUser[i] == me) {
        cout << ++count << ") "; printDate(bookDate[i]); cout << "  "; printHour(bookHour[i]); cout << "\n";
    }
    if (count == 0) cout << "(No bookings)\n";
    else cout << "Total: " << count * PRICE << " EGP\n";
    return count;
}

void cancelBooking(int me) {
    if (myBookings(me) == 0) return;
    int date = readDate(); if (date == -1) return;
    int idx = findBooking(date, readInt("Hour: "));
    if (idx == -1 || bookUser[idx] != me) { cout << "No booking under your name at this time.\n"; return; }
    for (int i = idx; i < bookCount - 1; i++) {
        bookDate[i] = bookDate[i + 1]; bookHour[i] = bookHour[i + 1]; bookUser[i] = bookUser[i + 1];
    }
    bookCount--; cout << "Booking cancelled.\n";
}

void signUp() {
    if (userCount >= MAX_USERS) { cout << "User limit reached.\n"; return; }
    string name, pass, phone;
    cout << "Username (3+ chars, no spaces): "; cin >> name;
    if (name.length() < 3 || name == "admin" || findUser(name) != -1) { cout << "Invalid or taken username.\n"; return; }
    cout << "Password (4+ chars): "; cin >> pass;
    if (pass.length() < 4) { cout << "Password too short.\n"; return; }
    cout << "Phone (11 digits starting with 01): "; cin >> phone;
    if (phone.length() != 11 || phone[0] != '0' || phone[1] != '1') { cout << "Invalid phone number.\n"; return; }
    userName[userCount] = name; userPass[userCount] = pass; userPhone[userCount++] = phone;
    cout << "Account created! You can log in now.\n";
}

void userMenu(int me) {
    int ch;
    do {
        cout << "\n=== Welcome " << userName[me] << " ===\n1) View schedule\n2) Book an hour\n3) My bookings\n4) Cancel booking\n0) Logout\n";
        ch = readInt("Choice: ");
        switch (ch) {
            case 1: { int d = readDate(); if (d != -1) showSchedule(d); break; }
            case 2: bookSlot(me); break;
            case 3: myBookings(me); break;
            case 4: cancelBooking(me); break;
            case 0: break;
            default: cout << "Invalid choice.\n";
        }
    } while (ch != 0);
}

void adminMenu() {
    int ch;
    do {
        cout << "\n=== Owner Dashboard ===\n1) All bookings\n2) Daily bookings + revenue\n0) Logout\n";
        ch = readInt("Choice: ");
        if (ch == 1) {
            if (bookCount == 0) cout << "No bookings yet.\n";
            for (int i = 0; i < bookCount; i++) {
                printDate(bookDate[i]); cout << " "; printHour(bookHour[i]);
                cout << " - " << userName[bookUser[i]] << " (" << userPhone[bookUser[i]] << ")\n";
            }
            cout << "Total revenue: " << bookCount * PRICE << " EGP\n";
        } else if (ch == 2) {
            int d = readDate(), n = 0; if (d == -1) continue;
            showSchedule(d);
            for (int i = 0; i < bookCount; i++) if (bookDate[i] == d) n++;
            cout << "Booked hours: " << n << " - Revenue: " << n * PRICE << " EGP\n";
        } else if (ch != 0) cout << "Invalid choice.\n";
    } while (ch != 0);
}

void login() {
    string name, pass;
    cout << "Username: "; cin >> name; cout << "Password: "; cin >> pass;
    if (name == "admin" && pass == "admin123") { adminMenu(); return; }
    int idx = findUser(name);
    if (idx == -1 || userPass[idx] != pass) { cout << "Wrong username or password.\n"; return; }
    userMenu(idx);
}

int main() {
    int ch;
    do {
        cout << "\n=== Football Pitch Booking ===\n1) Login\n2) Sign up\n0) Exit\n";
        ch = readInt("Choice: ");
        if (ch == 1) login(); else if (ch == 2) signUp(); else if (ch != 0) cout << "Invalid choice.\n";
    } while (ch != 0);
    cout << "Goodbye!\n"; return 0;
}
