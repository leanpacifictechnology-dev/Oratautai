# Ora Tautai (web app v0.1)

This is a fishing app for Rarotonga that runs in Chrome and installs to your home screen like a normal app.

- **Conditions:** a fishing score with the best time and where to go for the past 5 days and next 5 days. It also shows tides, moon and bite periods, wind, swell, current and sea temperature.
- **Map:** live GPS with speed, heading and depth under the boat. It shows your FAD and mark strike zones and the 300–400 m wahoo wall, and alerts you with vibration, a beep and a banner. Trips are recorded.
- **Catches:** a two-tap catch log that also records the spot and the conditions. You can copy it as CSV.
- **Settings:** add FADs from your chartplotter numbers, share marks with your crew, and make a backup.

Everything you enter stays on your phone. The app keeps working offshore once it has loaded at home.

## Put it online (free, GitHub Pages)
1. Use the GitHub repo `Oratautai` (it must be public for free Pages hosting) and upload all the files in this folder, including the `.github` folder.
2. In the repo, go to **Settings → Pages → Source** and choose **GitHub Actions**.
3. Open the **Actions** tab. "Publish Ora Tautai" runs for about a minute.
4. Your app is now at `https://orotautai.com` (custom domain; DNS at DreamHost points to GitHub Pages). The old address `https://leanpacifictechnology-dev.github.io/Oratautai/` redirects there.

## Install on the phone
Open the link in **Chrome**, then tap **⋮ → Add to Home screen / Install app**. Do this at home on Wi-Fi so the depth map and conditions download.

## Turn it into a Play Store app later
Go to https://www.pwabuilder.com, enter the app's link and choose **Android**. It produces a Play Store package from this same web app.

Not for navigation. Weather and marine data come from Open-Meteo.com (free for non-commercial use; buy a key before selling the app). Depth comes from NOAA SRTM15+ and the map from © OpenStreetMap.
