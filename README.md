# Claude Usage Card

Lovelace cards for Home Assistant that show how much of an AI coding plan you have used (Claude, Codex, Grok): the limits, when they reset, your weekly pace, the extra usage or spend and the status of the service.

The cards read the sensors of one of these integrations. Pick a device, the card finds its sensors by itself.

| Integration | Platform | What the card shows |
|---|---|---|
| [Claude Usage](https://github.com/trickv/hass-claude-usage) | `hass_claude_usage` | Session, week and per-model limits, weekly pace, extra credits, API errors |
| [Codex Usage](https://github.com/LucaFSmart/codex-usage) | `codex_usage` | 5-hour and weekly windows, plan in the title, spend |
| [Grok Usage](https://github.com/VPecquerie/ha-grok-usage) | `grok_usage` | Weekly included usage, API errors |

## Features

- One bar per limit, in the order session, all models, then each model (`Week · Fable`), coloured green, orange or red against your thresholds
- When each limit resets: `resets in 4 d 4 h · Fri 20:00`, in the Home Assistant time zone
- The highest limit, big, in the header: the one that will stop you first
- Weekly pace: `6.9 pts under the weekly pace`, orange when you are over it
- Extra usage credits, when extra usage is on: `400.51 / 400 credits`
- API errors of the last refresh, when there are some
- Status dots for any Statuspage indicator sensor (`none`, `minor`, `major`, `critical`), such as a REST sensor on `status.claude.com/api/v2/status.json`
- A tap on a bar, the value or a status dot opens its more-info dialog
- **Mini card**: the header and the highest limit only
- English and French, follows the Home Assistant language

## Installation

### Marketplace

1. **Settings → Marketplace → Add from link**
2. Add `https://github.com/VPecquerie/ha-claude-usage-card`, type **Dashboard**
3. Install **Claude Usage Card**, then reload the browser

The Marketplace registers the dashboard resource for you.

### Manual

Copy `claude-usage-card.js` to `/config/www/` and add `/local/claude-usage-card.js` as a **JavaScript module** resource.

## Configuration

```yaml
type: custom:claude-usage-card
device: 91a217e0c1d2...        # or entity: sensor.claude_usage_max_week_usage
status:
  - sensor.claude_status
  - entity: sensor.chatgpt_status
    name: ChatGPT
```

```yaml
type: custom:claude-usage-mini-card
entity: sensor.claude_usage_team_week_usage
```

| Option | Default | Description |
|---|---|---|
| `device` | First Claude Usage device | Device id of the plan to show |
| `entity` | | Any entity of that device, instead of `device` |
| `platform` | `hass_claude_usage` | Without `device` nor `entity`: the integration whose first device is shown (`codex_usage`, `grok_usage`) |
| `name` | `<Claude, Codex or Grok> <plan>` | Card title; the plan comes from the Codex plan sensor, or from the Claude device name (`Claude Usage (Name - Max)` gives `Claude Max`) |
| `status` | | One entity, or a list of entities or `{entity, name}`, read as Statuspage indicators |
| `warning` | `60` | Percent from which a bar turns orange |
| `critical` | `85` | Percent from which a bar turns red |
| `language` | Home Assistant language | `en` or `fr` |

### Which sensors

The card prefers the per-limit sensors (those with a `kind` attribute: `session`, `weekly_all`, `weekly_scoped`). Without them it falls back to the session, week and Sonnet usage sensors and their reset times. Unavailable sensors are left out.

## Development

```sh
npm test       # node --test
npm run check  # syntax check
```

## License

MIT
