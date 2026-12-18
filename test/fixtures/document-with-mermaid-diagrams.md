# Accounts service

This document describes how the accounts service handles the people who use the product: how they sign up, how they log in, how their sessions are kept, and what happens when they forget a password or want to leave. Every flow has a diagram next to the text that explains it.

## Overview

The accounts service sits behind the gateway. The browser never talks to it directly. The service keeps its records in one database and hands every mail it wants sent to the mailer, which sends it later.

```mermaid
flowchart LR
    Browser --> Gateway
    Gateway --> Accounts
    Accounts --> Database
    Accounts --> Mailer
    Mailer --> Inbox
```

## Signing up

A person signs up with a mail address and a password. The service refuses an address that already has an account, and it refuses a password that breaks the password rules further down. An account that was just made cannot log in until its address has been confirmed.

```mermaid
flowchart TD
    Start[Open the sign-up page] --> Form[Fill in address and password]
    Form --> Taken{Does the address have an account?}
    Taken -- yes --> Refuse[Say the address is in use]
    Taken -- no --> Rules{Does the password follow the rules?}
    Rules -- no --> Explain[Say which rule it breaks]
    Rules -- yes --> Create[Make the account]
    Create --> Mail[Queue the confirmation mail]
```

The same flow, seen as the messages that go back and forth between the parts:

```mermaid
sequenceDiagram
    participant B as Browser
    participant G as Gateway
    participant A as Accounts
    participant M as Mailer
    B->>G: POST /signup
    G->>A: make an account
    A->>A: check address and password
    A->>M: queue the confirmation mail
    A-->>G: account made
    G-->>B: show the check-your-mail page
```

## Confirming an address

The confirmation mail holds a link with a token in it. The token works once and stops working after two days. Following the link with a token that has stopped working offers to send a new mail.

```mermaid
flowchart TD
    Link[Follow the link in the mail] --> Known{Is the token known?}
    Known -- no --> Unknown[Show the link-not-valid page]
    Known -- yes --> Fresh{Is the token younger than two days?}
    Fresh -- no --> Again[Offer to send a new mail]
    Fresh -- yes --> Confirm[Mark the address as confirmed]
    Confirm --> Welcome[Show the welcome page]
```

## Password rules

A password has to be at least twelve characters long. There is no upper limit that a person would run into: the service accepts anything up to a thousand characters, and it does not cut a long password short without saying so. A password that is too long is refused with a message that says how long it may be.

The service does not ask for a mix of capitals, digits and symbols. Rules like that push people towards passwords that are hard to remember and easy to guess, such as a common word with a capital at the front and a digit at the back. Length does more for a password than variety does, so length is the only thing that is asked for.

A password may hold any character, spaces included. Spaces at the start and at the end are kept as they were typed. The service never changes what was typed before it stores the result: it does not lower the case, it does not trim, and it does not replace characters that look alike with one another.

Every new password is looked up in a list of passwords that are known to have leaked. The list is kept on the service itself, so the password never leaves it for the lookup. A password that is on the list is refused, with a message that says it has turned up in a leak somewhere and should not be used anywhere.

The address of the account may not be used as its password, and neither may the name the person gave when signing up. The check ignores case, and it also refuses a password that is the address or the name with a few digits added at the end, since that is the first thing anyone guessing would try.

Passwords are never stored. What is stored is the outcome of a slow hash made for passwords, with a salt of its own for every account. The cost of the hash is set so that one check takes about a quarter of a second on the machines the service runs on, and that setting is looked at again every year.

When the cost of the hash is raised, the stored outcomes are not all redone at once, since the service does not have the passwords to redo them with. Each one is redone the next time its owner logs in, at the moment the password is at hand. Accounts that nobody logs in to keep their old outcome until someone does.

A person can change a password at any time from the settings page. The change asks for the current password first, even though the person is logged in, so that someone who walks up to an unlocked computer cannot lock the owner out. The new password goes through the same checks as a first one.

Changing a password ends every other session of the account. The session the change was made from stays, so the person is not thrown out of the page they are on. A mail goes to the address of the account to say that the password was changed, with a link to follow if the owner did not do it.

The service does not make people change a password on a schedule. A password that has not leaked does not get weaker with age, and forced changes mostly lead to the old password with one character changed. A change is forced only when there is a reason to think the password is known to someone else.

There are no security questions. The answers to questions about a first pet or a street are easy to find out and easy to forget, which makes them worse than the password they are meant to stand in for. An account that has lost its password is recovered through its mail address and in no other way.

The login page and the sign-up page both let a password manager fill the fields in, and both allow pasting. Fields are marked so that a password manager can tell a field for a current password from a field for a new one, and offers to make a password where a new one is asked for.

While a password is typed it is hidden, with a button beside the field that shows it for as long as the button is held. Showing it on purpose helps people who type long passwords catch a mistake before sending the form, and it costs nothing on a screen nobody else is looking at.

Messages about a refused password say exactly what was wrong with it. A message that only says the password is not good enough leaves a person guessing and trying again, and each try is one more time the password travels over the network and is handled by the service.

None of these rules are checked in the browser alone. The browser checks them to give an answer while the person is still typing, and the service checks them again when the form arrives, since a request does not have to come from the page that the service handed out.

The rules are the same for everyone. People who run the product for an organisation, and the people who work on the service itself, get no way around them and no weaker set of their own. An account with more rights has more to lose, so it has no less to protect it.

## Logging in

A person logs in with the address and the password of the account. The gateway passes the request on, and the accounts service answers with a session when both are right.

```mermaid
sequenceDiagram
    participant B as Browser
    participant G as Gateway
    participant A as Accounts
    participant D as Database
    B->>G: POST /login
    G->>A: check address and password
    A->>D: read the account
    D-->>A: stored hash and salt
    A->>A: hash the password and compare
    A-->>G: a new session
    G-->>B: set the session cookie
```

What the service decides between the request and the answer:

```mermaid
flowchart TD
    Request[A login request arrives] --> Account{Is there an account for the address?}
    Account -- no --> Wrong[Answer that address or password is wrong]
    Account -- yes --> Locked{Is the account locked?}
    Locked -- yes --> Wait[Answer when it can be tried again]
    Locked -- no --> Match{Does the password match?}
    Match -- no --> Count[Count the failed try]
    Count --> Wrong
    Match -- yes --> Session[Make a session]
```

### What the server checks

The answer to a wrong address is the same as the answer to a wrong password, word for word, and it takes the same time to come back. For an address without an account the service still runs the slow hash, on a made-up stored outcome, so that the time an answer takes does not give away whether the address is known.

An account whose address has not been confirmed cannot log in. The answer says so, since the person has just proved they know the password, and it offers to send the confirmation mail again. Nothing else about the account is given away before the address is confirmed.

Addresses are compared without regard to case, and with spaces at either end left out. An address is stored the way it was typed when signing up, and mail is sent to that spelling, since a mail server is free to treat capitals in the part before the at sign as different.

Every login request counts against a limit for the address that was typed and against a limit for the network address the request came from. The two limits are separate, so one person trying many addresses and many people trying one address are both slowed down, each by the limit that fits.

A request that is over a limit is not checked at all. It gets an answer that says how long to wait, and the wait is the same whether the password in the request was right or wrong. A right password that comes in while the limit is in force has to be sent again once the wait is over.

When a login succeeds, the count of failed tries for that account goes back to nothing. The time and the rough place of the login are written to the log of the account, where the person can read them back on the settings page next to a list of the sessions that are open.

A login from a browser the account has not been used with before leads to a mail to the address of the account. The mail says when the login happened and from what kind of device, and it has a link that ends every session and starts a password reset, for when the owner does not know the login.

The session that a login makes is tied to nothing but its own token. It is not tied to a network address, which changes for a phone that moves between networks, and it is not tied to the name the browser gives itself, which changes with every update of the browser.

The login form is sent over an encrypted connection and nowhere else. A request for the login page over a plain connection is sent on to the encrypted one before any page is shown, and the cookie that holds the session is marked so that the browser never sends it over a plain connection.

The password is not written to any log, not the service's own and not the gateway's. The gateway logs that a login request came in and how it was answered. The body of the request is left out of that log, and so is the cookie that came back.

After logging in, the person lands on the page they asked for before the login page got in the way, when that page belongs to the product. An address that points anywhere else is ignored, so that a link to the login page cannot be made to send people on to a page that looks like the product and is not.

## Sessions

A session is active while requests keep coming. It goes idle when none have come for a while and ends by itself when it has been idle for too long. Logging out ends it at once.

```mermaid
stateDiagram-v2
    [*] --> Active
    Active --> Idle: no request for thirty minutes
    Idle --> Active: any request
    Idle --> Expired: no request for fourteen days
    Active --> Revoked: logged out
    Idle --> Revoked: logged out elsewhere
    Expired --> [*]
    Revoked --> [*]
```

## Logging out

Logging out removes the session on the service before the cookie is cleared in the browser, so a copy of the cookie is worth nothing afterwards.

```mermaid
sequenceDiagram
    participant B as Browser
    participant G as Gateway
    participant A as Accounts
    B->>G: POST /logout
    G->>A: end this session
    A->>A: remove the session
    A-->>G: session ended
    G-->>B: clear the session cookie
    B->>G: GET the login page
```

## Resetting a password

A person who has forgotten a password asks for a reset with the address of the account. The page that follows says the same thing whether or not the address has an account.

```mermaid
flowchart TD
    Ask[Ask for a reset with an address] --> Has{Does the address have an account?}
    Has -- no --> Quiet[Send nothing]
    Has -- yes --> Token[Make a reset token]
    Token --> Send[Queue the reset mail]
    Quiet --> Page[Show the check-your-mail page]
    Send --> Page
```

The mail holds a link that works once, for one hour. Setting the new password ends every session of the account.

```mermaid
sequenceDiagram
    participant B as Browser
    participant G as Gateway
    participant A as Accounts
    participant M as Mailer
    B->>G: open the link from the mail
    G->>A: is this token good
    A-->>G: yes, for this account
    G-->>B: show the new-password form
    B->>G: POST the new password
    G->>A: set the password
    A->>A: end every session
    A->>M: queue the password-changed mail
    A-->>G: done
    G-->>B: show the login page
```

## Locked accounts

Five wrong passwords in a row lock an account for a while. Every lock that follows lasts longer than the one before it, up to a day.

```mermaid
flowchart TD
    Fail[A wrong password] --> Five{Is it the fifth in a row?}
    Five -- no --> Keep[Keep counting]
    Five -- yes --> Lock[Lock the account]
    Lock --> Longer[Double the wait of the last lock]
    Longer --> Tell[Mail the owner about the lock]
    Tell --> Over{Has the wait passed?}
    Over -- no --> Over
    Over -- yes --> Open[Let logins through again]
```

## Two-step login

An account can ask for a code from an authenticator app on top of the password. Turning it on takes a code from the app, so a setup that does not work never gets switched on.

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as Accounts
    participant P as Phone
    B->>A: turn two-step login on
    A-->>B: a secret as a picture to scan
    P->>P: scan the picture and store the secret
    P-->>B: the person reads the code and types it
    B->>A: the code
    A->>A: check the code against the secret
    A-->>B: backup codes to keep somewhere safe
```

With two-step login on, a right password is not enough for a session.

```mermaid
flowchart TD
    Right[The password is right] --> On{Is two-step login on?}
    On -- no --> Make[Make a session]
    On -- yes --> Code[Ask for a code]
    Code --> Good{Is the code right?}
    Good -- yes --> Make
    Good -- no --> Backup{Is it an unused backup code?}
    Backup -- yes --> Spend[Mark the backup code as used]
    Spend --> Make
    Backup -- no --> Deny[Count the failed try]
```

## Deleting an account

Deleting an account asks for the password once more. The account is closed at once and its records are removed after thirty days, which leaves time to undo a mistake.

```mermaid
flowchart TD
    Want[Ask to delete the account] --> Pass{Is the password right?}
    Pass -- no --> Stay[Leave the account as it is]
    Pass -- yes --> Close[Close the account and end its sessions]
    Close --> Days{Have thirty days passed?}
    Days -- no --> Undo{Did the owner log in to undo it?}
    Undo -- yes --> Back[Open the account again]
    Undo -- no --> Days
    Days -- yes --> Remove[Remove the records]
```

## Audit log

Everything the service does to an account is written down: what happened, when, and from where. The owner can read the entries of the last ninety days.

```mermaid
flowchart LR
    Login[Logins] --> Log[Audit log]
    Change[Password changes] --> Log
    Reset[Resets] --> Log
    Lock[Locks] --> Log
    Log --> Owner[Settings page of the owner]
    Log --> Store[Long-term store]
```

## Limits on requests

The gateway counts requests before they reach the service, so that a flood of them costs the service nothing.

```mermaid
flowchart TD
    In[A request arrives at the gateway] --> Counted[Count it for its network address]
    Counted --> Over{Is the count over the limit?}
    Over -- yes --> Slow[Answer that it is too many requests]
    Over -- no --> Pass[Pass it on to the accounts service]
    Pass --> Answer[Send the answer back]
```
