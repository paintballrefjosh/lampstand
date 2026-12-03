import { Controller, Get } from "@nestjs/common";
import { findKnownSetting, isColorTheme, type ColorTheme } from "@lampstand/shared";
import { Public } from "../auth/public.decorator";
import { SettingsService } from "./settings.service";

/**
 * Public-facing site identity. The web app's TopBar (which renders on signed-out
 * pages too) needs to read these values without an auth round-trip, so this
 * endpoint is intentionally @Public — but only ever returns the small handful
 * of strings that appear in the UI chrome anyway.
 *
 * If you add more values here, keep them visible-to-everyone things (name,
 * tagline) — not anything secret.
 */
/** Never saved: the catalogue's text. Saved blank: nothing (an admin hid it). */
function defaultSigninMessage(): string {
  const d = findKnownSetting("site.signin_message")?.defaultValue;
  return typeof d === "string" ? d : "";
}

@Controller("site")
export class SiteController {
  constructor(private readonly settings: SettingsService) {}

  @Public()
  @Get("identity")
  async identity(): Promise<{ name: string; tagline: string; signinMessage: string; colorTheme: ColorTheme }> {
    const [name, tagline, signinMessage, colorTheme] = await Promise.all([
      this.settings.get("site.name"),
      this.settings.get("site.tagline"),
      this.settings.get("site.signin_message"),
      this.settings.get("site.color_theme"),
    ]);
    return {
      name: typeof name === "string" && name.trim() ? name : "Lampstand",
      tagline: typeof tagline === "string" ? tagline : "",
      signinMessage: (typeof signinMessage === "string" ? signinMessage : defaultSigninMessage()).trim(),
      colorTheme: isColorTheme(colorTheme) ? colorTheme : "dark",
    };
  }
}
