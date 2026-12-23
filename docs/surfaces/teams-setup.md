# Set up Microsoft Teams

Nest reads the Teams channels that your team connects. It suggests what is worth keeping. A reviewer approves, edits or rejects each suggestion on its card in the channel.

Nest reads new messages only. It never reads the channel history. Private and shared channels can't be connected.

## Before you start

- You are a server administrator of this ContextNest server.
- `FEATURE_SURFACES=true` and `FEATURE_SURFACES_TEAMS=true` are set. See CONFIGURATION.md.
- `PUBLIC_BASE_URL` is the HTTPS address that Teams can reach.
- You can register an app in Microsoft Entra ID and upload a custom app in Teams.
- Your tenant is in the public Microsoft cloud. Government clouds (GCC, GCC High, DoD) are not supported.

## 1. Make the install

Send `POST /surfaces/teams/installs` with `{"home_nest_id": "<nest id>"}`.

The answer has `install_id` and `messaging_endpoint`. Keep both.

## 2. Register a single-tenant Azure bot

1. In the Azure portal, create an **Azure Bot**. For **Type of App**, select **Single Tenant**.
2. On the bot's **Configuration** page, set **Messaging endpoint** to the `messaging_endpoint` from step 1.
3. Copy the **Microsoft App ID** and the **App Tenant ID**.
4. In the app registration, make a **client secret**. Copy its value.
5. On the bot's **Channels** page, add **Microsoft Teams**.

## 3. Store the credentials

Send `PUT /surfaces/teams/installs/<install id>/credentials` with:

```json
{ "app_id": "<Microsoft App ID>", "app_password": "<client secret>", "tenant_id": "<tenant ID>" }
```

The server stores them sealed. It never shows the secret again. To change one, send it again.

## 4. Upload the app manifest

1. Get `GET /surfaces/teams/installs/<install id>/manifest`.
2. Save the `manifest` value as `manifest.json`.
3. Add two icons: `color.png` (192×192) and `outline.png` (32×32, white on transparent).
4. Zip the three files. Do not put them in a folder inside the zip.
5. In Teams, go to **Apps → Manage your apps → Upload an app**, and upload the zip. A Teams admin may need to allow custom apps first.

The manifest asks for these team permissions: read channel messages (`ChannelMessage.Read.Group`), read channel settings (`ChannelSettings.Read.Group`) and read the team roster (`TeamMember.Read.Group`).

## 5. Claim the tenant

1. Send `POST /surfaces/teams/installs/<install id>/claim`. The answer has a `code`. The code works once, for 15 minutes.
2. In Teams, open a chat with the Nest app and send it the code.
3. Nest answers that it is connected. Your Teams account is now linked to your ContextNest account.

## 6. Connect a channel

1. Add the Nest app to a team.
2. Bind a standard channel of that team to a nest with `POST /surfaces/bindings`, as for Slack.

The guard checks that every reader of the nest is in the channel. If not, Nest refuses the channel and says why.

## Disconnect

To stop Nest in a team, a team owner removes the Nest app from the team. Nest stops listening in every channel of that team, deletes the messages it held, and withdraws open cards.
