import Link from "next/link";
import { BookOpen } from "lucide-react";
import { KNOWN_SETTINGS, PERMISSIONS, SIGNAGE_GENERAL_KEYS, SIGNAGE_SECURITY_KEYS } from "@lampstand/shared";
import { viewerPermissions } from "@/lib/load-module-settings";
import { Bullets, Callout, GuidePage, GuideSection, GuideSub, SettingsReference, Steps, Troubleshooting, type GuideEntry } from "@/components/guide";

export const dynamic = "force-dynamic";

const pick = (keys: readonly string[]) => keys.map((k) => KNOWN_SETTINGS.find((s) => s.key === k)).filter((s): s is (typeof KNOWN_SETTINGS)[number] => !!s);

const lk = "text-brand-600 underline dark:text-brand-400";

/**
 * The Signage guide: what the module is, how to bring a Pi into it, how to use it day to day, what to do when something is
 * wrong, and what each setting means. Lives inside the module (a tab of its own) so everything stays in one place; the design
 * record is docs/signage.md and this page must stay true to it. The settings tables are read from the catalog.
 * Parts only a Signage administrator can use are left out for everyone else.
 */
export default async function SignageGuidePage() {
  const perms = await viewerPermissions();
  const admin = perms.has(PERMISSIONS.SIGNAGE_ADMIN);
  const write = perms.has(PERMISSIONS.SIGNAGE_WRITE_ANY);
  const some = !write && perms.has(PERMISSIONS.SIGNAGE_WRITE_AREA);

  const contents: GuideEntry[] = [
    { id: "overview", title: "What Signage does" },
    ...(admin ? [{ id: "quick-start", title: "Quick start" }, { id: "provisioning", title: "Adopting a Raspberry Pi" }] : []),
    { id: "day-to-day", title: "Day to day" },
    { id: "live-feed", title: "Switching to the live feed" },
    ...(admin ? [{ id: "who-may", title: "Letting a group change only some screens" }] : []),
    ...(admin ? [{ id: "device-buttons", title: "The device page buttons" }] : []),
    { id: "troubleshooting", title: "When something is wrong" },
    ...(admin ? [{ id: "settings", title: "Settings reference" }] : []),
  ];

  return (
    <GuidePage
      title="Signage guide"
      icon={BookOpen}
      intro="How the TV screens work, how to bring a Raspberry Pi into the system, and what to do when a screen misbehaves."
      contents={contents}
    >
      <Callout>
        <p>
          <strong>Not yet proven on real equipment.</strong> Signage was built and tested against simulated Pis. The steps here follow what the dashboard does, but the first real Pis may behave differently. If something in this guide does not match what you see, trust what you see and tell the
          person who looks after the dashboard.
        </p>
      </Callout>

      <GuideSection id="overview" title="What Signage does">
        <p>
          Each TV is driven by a small Raspberry Pi behind it. You choose what a <strong>screen</strong> shows here, in the dashboard; the Pi plays it. The Pi keeps what it was last sent, so a screen carries on playing (and keeps its TV power times) if the dashboard or the Wi-Fi is down.
        </p>
        <Bullets>
          <li>
            <strong>Media</strong> are the pictures and videos you upload. They are converted once so every Pi can play them. Folders (and folders inside them) keep a large library tidy: they are shown as a tree beside the files. Make one with <em>New folder</em>. Drag files onto a folder in the tree to move them (dragging a ticked file takes every ticked one), or tick files and use <em>Move</em>. Uploads made inside a folder stay there. <em>Find</em> looks through every folder.
          </li>
          <li>
            <strong>Playlists</strong> put media in order, with how long each item shows. Add them with <em>Add media from library</em>; changes to the items are saved as you make them, and <em>Edit</em> changes the name, description and default picture time, or deletes the playlist. The page lists them in three groups: <em>Active</em> (scheduled now or later, or a screen&apos;s fallback), <em>Past</em> (scheduled before, nothing coming up) and <em>Inactive</em> (not on any schedule or screen). The search bar at the top finds playlists by name in every folder, and keeps your search while you open one and come back. Rest the mouse on a picture, there or in a playlist, to see it larger. Click an item&apos;s <em>Enabled</em> pill to leave it out without removing it. An item is one file or a whole folder. A folder plays everything in it and in its folders as they are at that moment (its own files first, by name, then each folder inside), so adding, moving or deleting files there changes the screens without editing the playlist. You can also drop files onto a playlist page: they are stored at the top level of Media (or in your own media folder, if you may change only some) and added to the end. Playlists have folders of their own, which only keep a long list tidy: make one with <em>New folder</em> on the Playlists page, then drag playlists onto it or choose the folder under <em>Edit</em>.
          </li>
          <li>
            <strong>Screens</strong> are the places a TV hangs (Foyer, Cafe). A screen is what you plan for; the Pi behind it can be swapped without changing the plan.
          </li>
          <li>
            <strong>Schedule</strong> says which playlist a screen, a group of screens or every screen shows, and when. One entry can list several screens or groups, each with its own playlist (<em>Add screens</em> in the entry): a Sunday morning that every TV follows is one entry, and a screen listed twice (a group, and a screen in it) plays the most specific row. The times:  one time (a wedding, a conference) or repeating every week or on some weeks of the month (the first and last Saturday). Each entry has a priority from Lowest to Highest. <em>Switch the TVs off when it ends</em> turns a TV off at the end of an entry, unless another entry is on for that screen at that moment (one that follows straight on keeps it on). It also ends a power time early. On the month calendar, double-click a day to add to it, or right-click a day (or an event) for a small menu.
          </li>
          <li>
            <strong>Power</strong> (a tab that shows only when an administrator turns on <em>Use power times</em> in Signage settings; without it a schedule entry turns the TVs on with <em>Switch the TVs on for it</em> and off with <em>Switch the TVs off when it ends</em>, which is ticked for new entries) turns the TV on and off at set times, and the Pi keeps those times itself. It switches the TV only when a time starts or ends (and after the Pi restarts), so a TV changed with the remote in between is left that way. If a TV does not report being on a minute after it is told to, it is told once more; a minute after that the device and screen show an error.
          </li>
        </Bullets>
        <p>
          Where two entries meet on a screen, the one with the higher priority shows; two entries at the same priority are not allowed to overlap on a screen (saving says which one is in the way, so you can give one of them a different priority). When nothing is scheduled a screen shows its fallback playlist, and with none, the church logo. The next 14 days are sent to the Pi ahead of time.
        </p>
        <p>
          Your permission decides what you see: reading Signage shows the screens and content, editing content needs the moderator level, and only an administrator sees the Devices and Settings tabs.
        </p>
      </GuideSection>

      {admin ? (
        <GuideSection id="quick-start" title="Quick start" adminOnly>
          <Steps>
            <li>
              <strong>Flash a card.</strong> Use Raspberry Pi Imager to put Raspberry Pi OS Lite (64-bit) on the SD card. In Imager&apos;s settings give every Pi the <em>same</em> user name and password, turn on SSH, and add the Wi-Fi if the Pi will not be on a cable. Put the card in, plug in the TV and power.
            </li>
            <li>
              <strong>Tell the dashboard that login.</strong> Under <Link href="/signage/security" className={lk}>Settings, Security settings</Link> save the setup user name and password. It is used only to set Pis up, and you can type a different one for a single Pi.
            </li>
            <li>
              <strong>Find the Pi.</strong> On <Link href="/signage/devices" className={lk}>Devices</Link> a new Pi appears in the list, marked in amber, once the dashboard has scanned the network. If several Pis are new, use <em>Show a code</em> on each: it puts a number on that Pi&apos;s TV so you know which is which.
            </li>
            <li>
              <strong>Adopt it.</strong> Press <em>Adopt</em>, give it a name and choose the screen it drives (or make a new one). Watch the log; it takes a few minutes, and the Pi may restart itself at the end.
            </li>
            <li>
              <strong>Give the screen something to show.</strong> Upload media, put it in a playlist, then add the playlist to the screen&apos;s schedule (or make it the fallback).
            </li>
          </Steps>
        </GuideSection>
      ) : null}

      {admin ? (
        <GuideSection id="provisioning" title="Adopting a Raspberry Pi" adminOnly>
          <GuideSub title="What a Pi needs">
            <Bullets>
              <li>A Raspberry Pi 3B+, 4 or 5, on the latest Raspberry Pi OS (64-bit, the Debian 13 &quot;trixie&quot; release). The Lite image is best; the full desktop image works and is switched to console boot by setup. Anything else is refused with the reason.</li>
              <li>It must be reachable from the dashboard on port 22 (SSH) and have the correct time. Give each Pi a fixed address (a DHCP reservation) so the dashboard always finds it.</li>
            </Bullets>
          </GuideSub>
          <GuideSub title="How the dashboard finds and manages Pis">
            <p>
              Finding a Pi never signs in: the dashboard only looks for SSH on the networks it is told about and recognizes a Pi by its address and name. Passwords are used only when you press <em>Adopt</em>. After setup, the dashboard manages the Pi with its own key, not a password, and the Pi never calls the dashboard.
            </p>
          </GuideSub>
          <GuideSub title="What setup does">
            <p>Adopting checks the Pi, installs the player and the agent (the program that plays content and talks to the TV), puts the dashboard&apos;s key on it, and applies the Security settings. Every step is skipped if it is already done, so running it again is safe.</p>
          </GuideSub>
          <GuideSub title="Taking a Pi out again">
            <p>
              <em>Forget</em> on a device page returns the Pi to a normal Raspberry Pi first (the original login works again, the dashboard&apos;s key and lock-down are removed) and then drops it from the list. It restarts once or twice. If the dashboard cannot reach the Pi it will not forget it, because the Pi would stay locked to the dashboard&apos;s key; the page offers to forget it without a reset.
            </p>
          </GuideSub>
          <Callout kind="warning">
            <p>If you re-flash a Pi&apos;s card, the Pi shows a different SSH host key and the dashboard refuses to sign in until you press <em>Trust the new host key</em> on its device page. That check is what stops another machine taking over the address.</p>
          </Callout>
        </GuideSection>
      ) : null}

      <GuideSection id="day-to-day" title="Day to day">
        <Bullets>
          <li>
            <strong>
              <Link href="/signage" className={lk}>
                Screens
              </Link>
            </strong>
            : every screen, whether its Pi is online and what it is playing now.
          </li>
          <li>
            <strong>
              <Link href="/signage/media" className={lk}>
                Media
              </Link>
            </strong>
            {write ? ": upload pictures and videos. A file shows as converting for a short while before it can be used." : ": the pictures and videos available."}
          </li>
          <li>
            <strong>
              <Link href="/signage/playlists" className={lk}>
                Playlists
              </Link>
            </strong>
            : the order and length of each item.
          </li>
          <li>
            <strong>
              <Link href="/signage/schedules" className={lk}>
                Schedule
              </Link>
            </strong>
            : a month calendar of what shows when (switch to List for every entry). Use <em>Notice on every screen now</em> for something urgent. Changes are sent to the Pis on their own; <em>Send content now</em> on a device page sends them at once.
          </li>
          <li>
            <strong>
              <Link href="/signage/power" className={lk}>
                Power
              </Link>
            </strong>
            : when each TV turns on and off (only when <em>Use power times</em> is on in Signage settings).
          </li>
        </Bullets>
        {some ? (
          <p>
            You can look at all of this and change your own part: the screens and folders a Signage administrator gave your groups. The buttons appear where you may use them. A schedule entry can be changed when every screen in it is yours; any playlist can play on your screens, but only the playlists and media in your folders can be edited. If one of your playlists is also used on another screen, your changes show there too.
          </p>
        ) : !write ? (
          <p>You can look at all of this; changing it needs the moderator level on Signage, or a Signage administrator can give your group some screens and folders.</p>
        ) : null}
      </GuideSection>

      <GuideSection id="checks" title="Screens that are not doing what is scheduled">
        <p>
          While a screen should be showing something, the dashboard checks that the TV is on, that the Pi reports in, that it plays what the schedule says and that its content is up to date. A screen that is not gets a red border on the Screens page and the Floor plan (on the Floor plan, a screen playing something other than what is scheduled is drawn with orange stripes instead; one that is playing with all well is green, a warning is yellow and a Pi that does not answer is red),
          a red number on the Signage menu and a notification. A screen gets a grace period after a start or a change (5 minutes unless a Signage admin changes it in Settings) before it counts. Content that is still copying to the Pi is only a warning. Nothing is raised during maintenance mode, and a Pi that is offline is the offline alert&apos;s business.
        </p>
        <Bullets>
          <li>
            <strong>Pictures on the Screens page</strong> are a screenshot from the Pi, refreshed every few minutes (Settings sets how often, or off). A Pi whose TV is off is not asked. When a Pi moves to another playlist, or the one playing is changed, the old picture is dropped; until a new one arrives the Screens page shows the first item of what is scheduled.
          </li>
          <li>
            <strong>Sound</strong>: a video that has sound can be set to &quot;Play sound&quot; in the playlist; a screen has its own volume and a mute. Videos uploaded before sound was kept have none until they are uploaded again.
          </li>
          <li>
            <strong>Resolution</strong> is set per screen (720p, 1080p, 4K at 30 frames) and takes effect after <em>Apply settings</em> on the device, which restarts the Pi. Pictures and videos stay at most 1080p, so 4K only gives the TV a bigger signal, not a sharper picture.
          </li>
          <li>
            <strong>Apply settings</strong> on a Pi with the read-only root on now lifts it by itself (one restart) when a change needs it, and says so when the Pi did not keep something.
          </li>
          <li>
            <strong>
              <Link href="/signage/floorplan" className={lk}>
                Floor plan
              </Link>
            </strong>
            : buildings and floors, each floor with a picture for light mode and one for dark mode. With only one uploaded, it shows in both. Make the two the same size, so screens sit in the same spot in each. Pick the building and floor from the path at the top ("Main building / Main floor"): each opens a list with Add, and Rename and Delete beside every entry. Point at a screen to see what it is showing and the schedule entry running or coming next; select it to open its page. A Signage admin presses Edit to change anything: then drags screens onto the picture, or focuses one and uses the arrow keys (Shift for bigger steps). To take a screen off a floor (put on the wrong one, say), right-click it and choose Remove from this floor, or focus it and press Delete; it goes back to the "Screens not on a floor" card below the plan.
          </li>
        </Bullets>
      </GuideSection>

      <GuideSection id="live-feed" title="Switching to the live feed">
        <p>
          A TV with the live feed on one HDMI input and its Pi on another can switch between them by itself, following a ProPresenter timer, or from the <em>Go live</em> and <em>Back to slides</em> buttons (moderator level) on the screen&apos;s page and, for several screens at once, on the Screens page.
        </p>
        {admin ? (
          <Steps>
            <li>
              In ProPresenter, turn on the network setting, and add the computer on the <Link href="/propresenter/settings" className={lk}>ProPresenter settings</Link> page. There can be several, one for each room.
            </li>
            <li>
              In ProPresenter, make an <strong>elapsed time</strong> timer used for nothing else (for example <em>Lobby TV Live Feed</em>), a macro that starts it and a macro that stops it. Put the first macro on the slide where the TVs should go live and the second where they should come back.
            </li>
            <li>
              Edit each screen: set <em>TV control</em>, the <em>TV input the Pi is plugged into</em>, the <em>Live feed input</em>, and choose the timer under <em>Follow a ProPresenter timer</em> (with several ProPresenters the list is grouped by computer).
            </li>
            <li>Before a service, try both buttons on each screen and watch the TV, then start and stop the timer.</li>
          </Steps>
        ) : null}
        <Bullets>
          <li>Starting the timer switches the TV to the live feed; stopping it switches back. Only a change switches, so someone using the remote is left alone.</li>
          <li>A TV that is off is not switched, and never turned on.</li>
          <li>If the timer is never stopped, or ProPresenter goes away, the TV still goes back to the slides after the live feed time limit (90 minutes unless changed).</li>
          <li>A switch that fails is tried three times, then everyone with Signage access is notified: use the TV remote. The screen&apos;s page shows the last switch and anything that would stop the next one.</li>
        </Bullets>
      </GuideSection>

      {admin ? (
        <GuideSection id="who-may" title="Letting a group change only some screens" adminOnly>
          <p>
            Give the group the user level on Signage (Admin, Groups), then choose its areas under <Link href="/signage/access" className={lk}>Settings, Who may change what</Link>: screens, screen groups, playlist folders and media folders. Its members then see everything and change only that.
          </p>
          <Bullets>
            <li>A <strong>screen or screen group</strong> lets them add and change schedule entries that are only on those screens, and switch those screens to and from the live feed. Entries for all screens stay with moderators.</li>
            <li>A <strong>playlist or media folder</strong> lets them change what is in it and in the folders inside it. The folder itself stays where you put it.</li>
            <li>A playlist in their folder can be playing on other screens too; their changes show there. Keep playlists used everywhere in a folder of their own.</li>
            <li>They cannot change screens, screen groups, the floor plan, power times, Pis or settings.</li>
            <li>Moderators and administrators change everything, whatever is chosen here.</li>
          </Bullets>
        </GuideSection>
      ) : null}

      {admin ? (
        <GuideSection id="device-buttons" title="The device page buttons" adminOnly>
          <p>
            Each device page (<Link href="/signage/devices" className={lk}>Devices</Link>, then a Pi) shows what the Pi says it is playing (select the playlist&apos;s name to open it) and, under <em>What the screen shows</em>, what the schedule or the fallback says is due now. It also has a row of actions. Hover over the three that are easy to confuse to see a short reminder; here is the fuller version.
          </p>
          <Troubleshooting
            label="What the three maintenance buttons do"
            heads={["Button", "What it does", "When to use it"]}
            rows={[
              {
                symptom: <>Apply settings again</>,
                cause: <>Makes the Pi match the current Signage settings: login account, SSH rules, firewall, read-only root, Wi-Fi, time server, OS update window (and whether updates are automatic) and logs kept across restarts. Brings the agent up to date if it is behind. Does not change what the screen plays; restarts the Pi only if a boot setting needs it.</>,
                fix: <>Use after changing a setting, or when the page says &quot;Settings: not yet applied&quot;. It checks with a second login and undoes itself within 2 minutes if the dashboard could not get back in. Safe to repeat.</>,
              },
              {
                symptom: <>Update the agent</>,
                cause: <>Copies the agent version this dashboard carries to the Pi (checked against its hash), switches to it and restarts the agent, even if the version already matches.</>,
                fix: <>Use when the Agent line on the page is behind. If the new agent is not healthy within 2 minutes the Pi goes back to the old one. Settings and content are untouched.</>,
              },
              {
                symptom: <>Adopt again</>,
                cause: <>Runs the whole setup from the start: check, install or repair the player and agent, key, Security settings. You can change the name, the screen and the login for this Pi.</>,
                fix: <>Use for a Pi that failed setup, was re-flashed, or has stopped answering. It works even when the Pi is not currently working, and needs no password if the dashboard&apos;s key still opens it.</>,
              },
            ]}
          />
        </GuideSection>
      ) : null}

      <GuideSection id="troubleshooting" title="When something is wrong">
        <p>A Pi that needs attention shows a badge on its row, and the Devices tab shows how many. Start with the badge.</p>
        <Troubleshooting
          label="Signage troubleshooting"
          rows={[
            {
              symptom: <>A screen is black</>,
              cause: <>The TV is off or on another input, the Pi has no power, or the player has stopped.</>,
              fix: (
                <>
                  Check the TV and the Pi&apos;s power light. {admin ? "On the device page try Ask the TV, TV on, then Restart the player." : "Ask a Signage administrator to restart the player from the device page."}
                </>
              ),
            },
            {
              symptom: <>Offline</>,
              cause: <>The dashboard has not heard from the Pi for about 5 minutes while its screen should be on. A TV switched off by its power times is not a problem.</>,
              fix: <>Check power, the network cable or Wi-Fi, and that the Pi&apos;s address has not changed. The Pi keeps playing what it has meanwhile.</>,
            },
            {
              symptom: <>Content behind, or files missing</>,
              cause: <>The newest plan or some media has not reached the Pi, often because it was offline or a file is still converting.</>,
              fix: <>{admin ? "Press Send content now on the device page." : "Wait a few minutes; if it stays, ask a Signage administrator to send the content now."} A file still converting cannot be sent yet.</>,
            },
            {
              symptom: <>Settings not applied</>,
              cause: <>The Pi&apos;s lock-down or system settings differ from the Signage settings, usually because a setting was changed.</>,
              fix: <>{admin ? "Press Apply settings again on the device page." : "A Signage administrator can apply them from the device page."}</>,
            },
            {
              symptom: <>Host key changed</>,
              cause: <>The Pi at that address shows a different SSH identity: its card was re-flashed or replaced, or another machine took the address.</>,
              fix: <>{admin ? "If you know the Pi was re-flashed, press Trust the new host key on its device page, then Adopt again." : "Ask a Signage administrator; do not ignore it if nobody re-flashed the Pi."}</>,
            },
            {
              symptom: <>Adoption failed</>,
              cause: <>The log shows the step that stopped: wrong setup login, no sudo, an unsupported OS, or not enough space.</>,
              fix: <>{admin ? "Read the run log on the device page, fix the cause, then Adopt again." : "A Signage administrator can read the log on the device page."}</>,
            },
            {
              symptom: <>A screen shows its picture but the TV is off (or the reverse)</>,
              cause: <>The black OFF frame on the Screens page comes from what the Pi reads from the TV itself (standby or on), not from the schedule. The line under the name says where it came from. A TV that does not report its state (some only listen for the on command) shows its picture, with &quot;TV does not report its state&quot;. A TV off by its power times or its &quot;switch off when it ends&quot; is shown off even then.</>,
              fix: <>{admin ? "Edit the screen and tick \"This TV answers nothing while it is off\" for a TV that stays silent when off: no answer then shows as off. " : "A Signage administrator can mark a TV that stays silent while off, and its tile will then show OFF. "}A Pi that is not answering shows no TV state, only the schedule.</>,
            },
            {
              symptom: <>TV does not respond to on or off</>,
              cause: <>The TV is not answering the Pi over the network (Roku) or over HDMI-CEC.</>,
              fix: <>{admin ? "Use Ask the TV and Diagnostics on the device page. Check that CEC or network control is enabled in the TV's own settings." : "Check the TV's own settings for HDMI-CEC or network control; a Signage administrator can run diagnostics."}</>,
            },
            {
              symptom: <>Under-voltage, low disk, clock not in sync, or a hot Pi</>,
              cause: <>A weak power supply, a nearly full card, no time source, or poor airflow.</>,
              fix: <>{admin ? "Run Diagnostics on the device page. " : ""}Replace the power supply with the official one, or move the Pi somewhere cooler. Until the clock is in sync the Pi plays the fallback and skips TV power times. The Devices page shows each Pi&apos;s time at its last check and warns when it differs from the dashboard&apos;s (the limits are in Settings).</>,
            },
            {
              symptom: <>The last OS update failed</>,
              cause: <>The package mirrors could not be reached, apt reported an error, or the update was cut off by a restart or power cut. The Pi finishes or retries an interrupted update once by itself and turns the read-only system back on.</>,
              fix: <>{admin ? "Look at the Pi's logs, then press Install OS updates. " : "Ask a Signage admin to look. "}The message goes when an update succeeds.</>,
            },
            {
              symptom: <>A Pi dropped off the network</>,
              cause: <>Wi-Fi or router trouble.</>,
              fix: <>The Pi reconnects after 5 minutes by itself, and as a last resort restarts once after 30 minutes (it waits while something scheduled is showing, up to 6 hours). Its logs record each step.</>,
            },
            {
              symptom: <>A TV came on after a Pi restarted</>,
              cause: <>The Pi&apos;s picture can wake the TV.</>,
              fix: <>If power times say it should be off, the Pi sends standby for a few minutes after starting. A TV that does not report its state is shown as not confirmed off.</>,
            },
          ]}
        />
      </GuideSection>

      {admin ? (
        <GuideSection id="settings" title="Settings reference" adminOnly>
          <p>
            Every setting is changed on the module&apos;s own pages: <Link href="/signage/security" className={lk}>Security settings</Link> for how a Pi is adopted and locked down, and <Link href="/signage/settings" className={lk}>Settings</Link> for the rest. A changed setting reaches a Pi the next time its settings are applied; until then the Pi is marked as differing. This list is read from the settings themselves, so it matches what the pages show.
          </p>
          <Callout>
            <p>The lock-down choices start relaxed while the module is being tried on real Pis, so that you can still log in to a Pi to find out what is wrong. Turn them on once the Pis behave; the Security overview lists each relaxed choice.</p>
          </Callout>
          <GuideSub title="Security settings">
            <SettingsReference settings={pick(SIGNAGE_SECURITY_KEYS)} label="Signage security settings" />
          </GuideSub>
          <GuideSub title="General settings">
            <SettingsReference settings={pick(SIGNAGE_GENERAL_KEYS)} label="Signage general settings" />
          </GuideSub>
        </GuideSection>
      ) : null}
    </GuidePage>
  );
}
