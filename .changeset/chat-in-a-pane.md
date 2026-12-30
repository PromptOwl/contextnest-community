---
"@promptowl/contextnest-community": minor
---

Chat can be shown in a pane of another program's window. `/chat?frame=none` and `/nest/<id>/chat?frame=none` leave out the web app's rail, header and footer, and stay that way through another conversation and a reload. A document, or anything else that is not chat, opens in a new window as the full web app. When nobody is signed in the page goes to `/signed-out` instead of the login form. `analytics=off` in the address of any page sends nothing to the analytics host. Without these the web app is as before, and which sites may put it in an iframe does not change.
