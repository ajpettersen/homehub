// ── Today in history, for the family news (the owner, 2026-12-28) ───────────
//
// One true, kid-friendly thing per day at most, by month and day: inventions,
// space, exploring, sports, animals, books. No deaths, wars, disasters, crime,
// religion or party politics. A fixed list: no model, nothing fetched. Each
// date was checked against the source beside it on 2026-12-28 (web search
// results quoting it, and all of them searched again that day; the pages
// themselves couldn't be opened. Where most sources disagreed about the day
// itself, it was given another event). A day that isn't here has no history that
// morning: never add one from memory.
//
// Pure: test/kiosk-news.test.mjs checks the dates and the words.

export interface HistoryEntry { year: number; text: string; source: string }

export const HISTORY: Readonly<Record<string, HistoryEntry>> = {
  "12-29": { year: 1800, text: "Charles Goodyear was born. He heated rubber with sulfur and invented a new kind of rubber!", source: "https://lemelson.mit.edu/resources/charles-goodyear" },
  "12-30": { year: 1865, text: "Rudyard Kipling was born, and he grew up to write The Jungle Book!", source: "https://www.biography.com/authors-writers/rudyard-kipling" },
  "12-31": { year: 1879, text: "Thomas Edison showed his electric light bulbs to the public for the first time!", source: "https://www.history.com/this-day-in-history/december-31/edison-demonstrates-incandescent-light" },
  "01-01": { year: 1801, text: "an astronomer named Giuseppe Piazzi discovered Ceres, a dwarf planet between Mars and Jupiter!", source: "https://www.jpl.nasa.gov/news/ceres-keeping-well-guarded-secrets-for-215-years/" },
  "01-02": { year: 2004, text: "a spacecraft named Stardust flew past a comet and caught some of its dust!", source: "https://science.nasa.gov/mission/stardust" },
  "01-03": { year: 1892, text: "J. R. R. Tolkien was born, and he grew up to write The Hobbit!", source: "https://www.biography.com/authors-writers/jrr-tolkien" },
  "01-04": { year: 1809, text: "Louis Braille was born. He invented a way to read with your fingertips, using raised dots!", source: "https://afb.org/blindness-and-low-vision/braille/what-braille" },
  "01-05": { year: 1933, text: "workers started building the Golden Gate Bridge in San Francisco!", source: "https://www.goldengate.org/bridge/history-research/bridge-construction/construction/" },
  "01-06": { year: 1912, text: "a scientist named Alfred Wegener shared a surprising idea: the continents move!", source: "https://www.aps.org/apsnews/2019/01/alfred-wegener-theory-continental-drift" },
  "01-07": { year: 1610, text: "Galileo looked at Jupiter through his telescope and first saw some of its moons!", source: "https://www.nasa.gov/history/410-years-ago-galileo-discovers-jupiters-moons" },
  "01-08": { year: 1942, text: "Stephen Hawking was born, and he grew up to study black holes!", source: "https://www.hawking.org.uk/biography" },
  "01-09": { year: 2007, text: "the very first iPhone was shown to the world!", source: "https://www.history.com/this-day-in-history/january-9/steve-jobs-debuts-the-iphone" },
  "01-10": { year: 1863, text: "the world's first underground railway opened to the public in London!", source: "https://tfl.gov.uk/info-for/media/press-releases/2023/january/happy-birthday-london-underground-the-tube-celebrates-160-years-of-serving-the-capital" },
  "01-11": { year: 1935, text: "Amelia Earhart took off from Hawaii and became the first person to fly from there to California alone!", source: "https://pioneersofflight.si.edu/node/332" },
  "01-12": { year: 1876, text: "Jack London was born. He wrote The Call of the Wild, about a dog named Buck!", source: "https://www.biography.com/authors-writers/a94907403/jack-london" },
  "01-13": { year: 1930, text: "the first Mickey Mouse comic strip came out in newspapers!", source: "https://d23.com/first-mickey-mouse-comic-strip/" },
  "01-14": { year: 2005, text: "a space probe named Huygens landed on Titan, a moon of Saturn!", source: "https://www.jpl.nasa.gov/news/nasa-and-esa-celebrate-10-years-since-titan-landing/" },
  "01-15": { year: 1967, text: "the very first Super Bowl was played, and the Green Bay Packers won it!", source: "https://www.pro-football-reference.com/super-bowl/i.htm" },
  "01-16": { year: 1978, text: "NASA announced its first astronaut class with women in it, and Sally Ride was one of them!", source: "https://www.nasa.gov/history/sally-ride-first-american-woman-in-space/" },
  "01-17": { year: 1706, text: "Benjamin Franklin was born, and he had a bright idea: a metal rod that keeps buildings safe from lightning!", source: "https://fi.edu/en/science-and-education/benjamin-franklin/inventions" },
  "01-18": { year: 1882, text: "A. A. Milne was born, and he grew up to write Winnie the Pooh!", source: "https://www.cbc.ca/books/90-weird-and-wonderful-facts-about-winnie-the-pooh-1.4089859" },
  "01-19": { year: 2006, text: "a spacecraft named New Horizons blasted off on its way to Pluto!", source: "https://www.nasa.gov/image-article/january-19-2006-new-horizons-launches-pluto/" },
  "01-20": { year: 1930, text: "Buzz Aldrin was born, and he became the second person ever to walk on the moon!", source: "https://www.space.com/16280-buzz-aldrin.html" },
  "01-21": { year: 1976, text: "the Concorde began carrying passengers. It was an airplane faster than sound!", source: "https://www.guinnessworldrecords.com/world-records/472739-first-scheduled-supersonic-passenger-flight" },
  "01-22": { year: 1992, text: "Roberta Bondar blasted off and became the first Canadian woman in space!", source: "https://www.asc-csa.gc.ca/eng/missions/sts-042.asp" },
  "01-23": { year: 1960, text: "two explorers rode down to the deepest known place in the whole ocean!", source: "https://www.guinnessworldrecords.com/world-records/600623-first-dive-to-the-challenger-deep-by-a-crewed-vessel" },
  "01-24": { year: 1986, text: "a spacecraft named Voyager 2 flew past the planet Uranus and took its picture!", source: "https://www.jpl.nasa.gov/news/voyager-mission-celebrates-30-years-since-uranus/" },
  "01-25": { year: 1924, text: "the first Winter Olympics opened in Chamonix, France!", source: "https://www.history.com/this-day-in-history/January-25/first-winter-olympics" },
  "01-26": { year: 1926, text: "an inventor named John Logie Baird showed people something brand new: television!", source: "https://ethw.org/Milestones%3AFirst_Public_Demonstration_of_Television%2C_1926" },
  "01-27": { year: 1888, text: "the National Geographic Society became official!", source: "https://education.nationalgeographic.org/resource/national-geographic-society-founded" },
  "01-28": { year: 1958, text: "the LEGO company asked for a patent on its building brick!", source: "https://lego.com/en-gb/history/articles/d-the-stud-and-tube-principle" },
  "01-29": { year: 1886, text: "Karl Benz asked for a patent on his motor car, and it had just three wheels!", source: "https://group.mercedes-benz.com/company/tradition/company-history/1885-1886.html" },
  "01-30": { year: 1924, text: "Lloyd Alexander was born, and he grew up to write a prize-winning fantasy, The High King!", source: "https://en.wikipedia.org/wiki/Lloyd_Alexander" },
  "01-31": { year: 1961, text: "a chimpanzee named Ham rode a rocket into space and came back safely!", source: "https://www.nasa.gov/image-article/chimpanzee-ham-with-trainers" },
};

const ONES = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const twoDigits = (n: number) => (n < 20 ? ONES[n]! : `${TENS[Math.floor(n / 10)]}${n % 10 ? `-${ONES[n % 10]}` : ""}`);
/** A year (1100 to 2099) as people say it: "eighteen oh one", "nineteen thirty-three", "two thousand four". */
export function yearWords(year: number): string {
  const century = Math.floor(year / 100);
  const rest = year % 100;
  if (century === 20 && rest < 10) return `two thousand${rest ? ` ${ONES[rest]}` : ""}`;
  return `${twoDigits(century)} ${rest === 0 ? "hundred" : rest < 10 ? `oh ${ONES[rest]}` : twoDigits(rest)}`;
}

/** The day's line, with how long ago worked out from the date, or null on a day that isn't on the list. */
export function historyLine(date: string): string | null {
  const entry = Object.hasOwn(HISTORY, date.slice(5)) ? HISTORY[date.slice(5)] : undefined;
  const ago = entry ? Number(date.slice(0, 4)) - entry.year : 0;
  return entry && ago > 1 ? `Today in history! In ${yearWords(entry.year)}, ${ago} years ago, ${entry.text}` : null;
}
