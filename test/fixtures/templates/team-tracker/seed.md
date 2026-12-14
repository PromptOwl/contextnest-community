---
id: team-tracker
version: 1
title: Team tracker (test fixture)
description: A small fixture template for the tests. A requests table, a dashboard and an app that writes to the table.
recipe: { name: Team tracker, purpose: "Track requests on a table, with a dashboard and an app." }
layers: [framework]
folders:
  - { path: work/, purpose: requests }
tags:
  - { tag: request, meaning: A request someone made. }
tables:
  - seeds/team-tracker/work/requests
artifacts:
  - seeds/team-tracker/work/requests-app
views:
  - seeds/team-tracker/work/dashboard
---
