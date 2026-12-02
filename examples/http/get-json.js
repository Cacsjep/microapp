// Ask a JSON API on the internet for the weather at a place and log it.
// The request leaves the camera: it goes to the host named in the URL.
// Any HTTP answer is a value, also 404 or 500: check `status`. `err` means no usable answer.
const place = { name: "Stockholm", latitude: 59.33, longitude: 18.07 };
const url = "https://api.open-meteo.com/v1/forecast?latitude=" + place.latitude + "&longitude=" + place.longitude + "&current=temperature_2m,wind_speed_10m";

const [res, err] = http.get(url, { Accept: "application/json" });
if (err) {
  log.error("No answer (" + err.code + "): " + err.message);
} else if (res.status !== 200) {
  log.warn("The server answered " + res.status + ": " + res.body.slice(0, 200));
} else {
  const data = JSON.parse(res.body);
  if (data.current) {
    log.info(place.name + ": " + data.current.temperature_2m + " " + data.current_units.temperature_2m + ", wind " + data.current.wind_speed_10m + " " + data.current_units.wind_speed_10m);
  } else {
    // On a PC (the stand-in) the answer is an echo of the request.
    log.info(data);
  }
}
