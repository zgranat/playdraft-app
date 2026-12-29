#!/usr/bin/env python3
"""
Team Handoffs: hand-picked pairs from one franchise, for posting in that team's
subreddit or fan pages. Each opens as a bonus board at #/handoff?g=<id>
(short link playdraft.app/t/<id>), with its own stats, never the daily streak.

    python3 scripts/social/team_bonus.py

Edit PAIRS below, then run it. It checks each pair (never teammates, solvable,
a known one-step route) and writes public/handoff/teams.json. gameday.py copies
those entries into bonus.json on every run, so they stay live.

DRIVES are longer team Handoffs that cross eras (Elway to Nix). The daily
player pool starts in 2002, so each drive has its own pool of everyone who was
on that team's roster since `since`, in public/handoff/pools/<id>.json. In the
game only that team's teammates link, there is no wild card, and a completion
is a first down. The pool files are built once; pass --refresh to rebuild them
with the current rosters:

    python3 scripts/social/team_bonus.py --refresh
"""
import json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from mine_handoff import FIRST, REL, Graph, connectors, get, on_team, KNOWN_OFF  # noqa: E402
from handoff_photos import mark  # noqa: E402

# id: (team label, start player, end player, preferred route player)
PAIRS = {
    "ravens": ("Ravens", "Ray Lewis", "Lamar Jackson", "Joe Flacco"),
    "bengals": ("Bengals", "Carson Palmer", "Joe Burrow", "Carlos Dunlap"),
    "bears": ("Bears", "Khalil Mack", "Caleb Williams", "Cole Kmet"),
}

# id: route = the answer shown at the end (must be a shortest chain).
# id: letters only, since /t/<digit> opens a vault puzzle (so "niners", not "49ers").
# codes = for a franchise that moved: (code in the roster files, code shown in
# the game, first season, last season). STL was the Cardinals before the Rams.
# known = fan favorites, best known first. They lead the search results, and
# tips and Rookie picks prefer them.
DRIVES = {
    "broncos": {
        "team": "Broncos", "abbr": "DEN", "since": 1983,
        "route": ["John Elway", "Rod Smith", "Champ Bailey", "Demaryius Thomas", "Courtland Sutton", "Bo Nix"],
        "known": [
            "John Elway", "Peyton Manning", "Terrell Davis", "Von Miller", "Shannon Sharpe", "Champ Bailey",
            "Demaryius Thomas", "Rod Smith", "Bo Nix", "Pat Surtain II", "Courtland Sutton", "Ed McCaffrey",
            "Steve Atwater", "Emmanuel Sanders", "Tim Tebow", "Jay Cutler", "Brandon Marshall", "Jake Plummer",
            "Clinton Portis", "Jason Elam", "Tom Nalen", "John Lynch", "Al Wilson", "Karl Mecklenburg",
            "Chris Harris Jr.", "Aqib Talib", "DeMarcus Ware", "Elvis Dumervil", "Wes Welker", "Eric Decker",
            "Julius Thomas", "Knowshon Moreno", "C.J. Anderson", "Phillip Lindsay", "Jerry Jeudy", "Russell Wilson",
            "Javonte Williams", "Justin Simmons", "Garett Bolles", "Quinn Meinerz", "Nik Bonitto", "Zach Allen",
            "Marvin Mims Jr.", "Brandon McManus", "T.J. Ward", "Derek Wolfe", "Danny Trevathan", "Malik Jackson",
            "Matt Prater", "Ryan Clady", "Brian Dawkins", "Kyle Orton", "D.J. Williams", "Brian Griese",
            "Mike Anderson", "Tatum Bell", "Trevor Pryce", "Bill Romanowski", "Neil Smith", "Gary Zimmerman",
            "Mark Schlereth", "Matt Lepsis", "Dennis Smith", "Vance Johnson", "Mark Jackson", "Ricky Nattiel",
            "Simon Fletcher", "Sammy Winder", "Bobby Humphrey", "Rich Karlis", "Louis Wright", "Randy Gradishar",
            "Olandis Gary", "Ashley Lelie", "Tony Scheffler", "Eddie Royal", "Peyton Hillis", "Bradley Chubb",
            "Noah Fant", "Drew Lock", "Teddy Bridgewater", "Joe Flacco", "Case Keenum", "Melvin Gordon",
        ],
    },
    "niners": {
        "team": "49ers", "abbr": "SF", "since": 1979,
        "route": ["Joe Montana", "Derrick Deese", "Brandon Lloyd", "Jimmie Ward", "Brock Purdy"],
        "known": [
            "Joe Montana", "Jerry Rice", "Steve Young", "Brock Purdy", "Ronnie Lott", "Frank Gore",
            "Patrick Willis", "George Kittle", "Terrell Owens", "Christian McCaffrey", "Nick Bosa", "Deebo Samuel",
            "Roger Craig", "Dwight Clark", "Colin Kaepernick", "Alex Smith", "Fred Warner", "Joe Staley",
            "Vernon Davis", "NaVorro Bowman", "Bryant Young", "Jeff Garcia", "Trent Williams", "Jimmy Garoppolo",
            "Richard Sherman", "Garrison Hearst", "Justin Smith", "Aldon Smith", "Brandon Aiyuk", "Kyle Juszczyk",
            "Michael Crabtree", "John Taylor", "Brent Jones", "Charles Haley", "Merton Hanks", "Ricky Watters",
            "Tom Rathman", "Deion Sanders", "Tim McDonald", "Dana Stubblefield", "Ken Norton", "William Floyd",
            "J.J. Stokes", "Julian Peterson", "Andre Carter", "Kevan Barlow", "Brandon Lloyd", "Nate Clements",
            "Isaac Bruce", "Shawntae Spencer", "Ahmad Brooks", "Eric Reid", "Anquan Boldin", "Carlos Hyde",
            "Arik Armstead", "DeForest Buckner", "Raheem Mostert", "Jaquiski Tartt", "Jimmie Ward", "Robbie Gould",
            "Phil Dawson", "David Akers", "Andy Lee", "Randy Moss", "Derrick Deese", "Tony Parrish", "Tim Rattay",
            "Trent Dilfer", "Shaun Hill", "Dre Greenlaw", "Dee Ford", "Mike Iupati", "Jesse Sapolu",
            "Harris Barton", "Keena Turner", "Eric Wright", "Randy Cross", "Freddie Solomon", "Fred Dean",
            "Bill Romanowski", "Guy McIntyre", "Steve Wallace", "Jauan Jennings", "Talanoa Hufanga",
            "Jeremy Newberry", "Marquise Goodwin", "Elijah Mitchell", "Ricky Pearsall", "Mac Jones",
        ],
    },
    "steelers": {
        "team": "Steelers", "abbr": "PIT", "since": 1970,
        "route": ["Terry Bradshaw", "Gary Anderson", "Chad Brown", "Ben Roethlisberger", "T.J. Watt"],
        "known": [
            "Terry Bradshaw", "Ben Roethlisberger", "Troy Polamalu", "T.J. Watt", "Hines Ward", "Jerome Bettis",
            "Franco Harris", "Joe Greene", "Jack Lambert", "Lynn Swann", "John Stallworth", "Mel Blount",
            "Jack Ham", "Antonio Brown", "Le'Veon Bell", "Rod Woodson", "Heath Miller", "James Harrison",
            "Cameron Heyward", "Greg Lloyd", "Kevin Greene", "Kordell Stewart", "Dermontti Dawson", "Alan Faneca",
            "Casey Hampton", "Mike Webster", "Joey Porter", "Maurkice Pouncey", "Santonio Holmes",
            "Antwaan Randle El", "Plaxico Burress", "Willie Parker", "LaMarr Woodley", "Lawrence Timmons",
            "James Farrior", "Ike Taylor", "Brett Keisel", "Aaron Smith", "Ryan Clark", "JuJu Smith-Schuster",
            "James Conner", "Minkah Fitzpatrick", "Najee Harris", "George Pickens", "Pat Freiermuth",
            "Kenny Pickett", "Mason Rudolph", "Aaron Rodgers", "DK Metcalf", "Neil O'Donnell", "Bubby Brister",
            "Louis Lipps", "Barry Foster", "Carnell Lake", "Levon Kirkland", "Chad Brown", "Tommy Maddox",
            "Jeff Reed", "Chris Boswell", "Mike Wallace", "Emmanuel Sanders", "Rocky Bleier", "L.C. Greenwood",
            "Donnie Shell", "Mark Malone", "Gary Anderson", "Tunch Ilkin", "Ernie Mills", "Yancey Thigpen",
            "Charles Johnson", "Jason Gildon", "Marvel Smith", "Larry Foote", "Ryan Shazier", "David DeCastro",
            "Alejandro Villanueva", "Marcus Gilbert", "Joe Haden", "Bud Dupree", "Stephon Tuitt", "Alex Highsmith",
            "William Gay", "Deshea Townsend", "Merril Hoge", "Tim Worley", "Eric Green", "Amos Zereoue",
            "Vance McDonald", "Diontae Johnson", "Russell Wilson", "Justin Fields", "Jaylen Warren",
        ],
    },
    "seahawks": {
        "team": "Seahawks", "abbr": "SEA", "since": 1976,
        "route": ["Steve Largent", "Brian Blades", "Walter Jones", "Jon Ryan", "Jarran Reed", "Sam Darnold"],
        "known": [
            "Steve Largent", "Russell Wilson", "Marshawn Lynch", "Richard Sherman", "Shaun Alexander",
            "Walter Jones", "Matt Hasselbeck", "Sam Darnold", "Jaxon Smith-Njigba", "Kam Chancellor",
            "Earl Thomas", "Bobby Wagner", "Cortez Kennedy", "Doug Baldwin", "Tyler Lockett", "DK Metcalf",
            "Kenny Easley", "Geno Smith", "Curt Warner", "Dave Krieg", "Jim Zorn", "Steve Hutchinson",
            "Lofa Tatupu", "Michael Bennett", "Cliff Avril", "K.J. Wright", "Golden Tate", "Jimmy Graham",
            "Percy Harvin", "Sidney Rice", "Bruce Irvin", "Marcus Trufant", "Darrell Jackson", "Bobby Engram",
            "Deion Branch", "Mack Strong", "Brandon Mebane", "Red Bryant", "Max Unger", "Russell Okung",
            "Chris Carson", "Rashaad Penny", "Kenneth Walker III", "Devon Witherspoon", "Leonard Williams",
            "Julian Love", "Zach Charbonnet", "Jamal Adams", "Quandre Diggs", "Jadeveon Clowney", "Frank Clark",
            "Jarran Reed", "Shaquill Griffin", "Steven Hauschka", "Jason Myers", "Jon Ryan", "Michael Dickson",
            "Ricky Watters", "Joey Galloway", "Chad Brown", "Shawn Springs", "Warren Moon", "Jon Kitna",
            "Rick Mirer", "Chris Warren", "Eugene Robinson", "John L. Williams", "Brian Blades", "Jacob Green",
            "Joe Nash", "Rufus Porter", "Michael Sinclair", "Sam Adams", "Trent Dilfer", "Itula Mili",
            "Grant Wistrom", "Julian Peterson", "Patrick Kerney", "Leroy Hill", "Chris Clemons", "Aaron Curry",
            "Charlie Whitehurst", "Tarvaris Jackson", "Matt Flynn", "Zach Miller", "Luke Willson",
            "Jermaine Kearse", "Byron Maxwell", "Jeremy Lane", "Will Dissly", "Noah Fant", "Charles Cross",
            "Abraham Lucas", "Boye Mafe", "Riq Woolen", "Cooper Kupp", "Robbie Tobeck", "Chris Gray",
            "Sean Locklear", "T.J. Houshmandzadeh", "Justin Forsett", "Nate Burleson", "John Carlson",
        ],
    },
    "commanders": {
        "team": "Commanders", "abbr": "WAS", "since": 1974,
        "route": ["Joe Theismann", "Darrell Green", "Chris Samuels", "Santana Moss", "Tress Way", "Jayden Daniels"],
        "known": [
            "Joe Theismann", "Darrell Green", "Jayden Daniels", "John Riggins", "Sean Taylor", "Clinton Portis",
            "Robert Griffin III", "Art Monk", "Champ Bailey", "Santana Moss", "Chris Cooley", "London Fletcher",
            "Ryan Kerrigan", "Terry McLaurin", "Trent Williams", "Kirk Cousins", "Doug Williams", "Mark Rypien",
            "Gary Clark", "Ricky Sanders", "Dexter Manley", "Russ Grimm", "Joe Jacoby", "Charles Mann",
            "Chris Samuels", "LaVar Arrington", "Stephen Davis", "Brian Mitchell", "Ken Harvey", "Alfred Morris",
            "DeSean Jackson", "Pierre Garcon", "Jordan Reed", "Brian Orakpo", "Josh Norman", "Chase Young",
            "Montez Sweat", "Jonathan Allen", "Daron Payne", "Brian Robinson", "Antonio Gibson", "Tress Way",
            "Zach Ertz", "Bobby Wagner", "Marcus Mariota", "Mark Brunell", "Jason Campbell", "Patrick Ramsey",
            "Brad Johnson", "Gus Frerotte", "Heath Shuler", "Trent Green", "Rod Gardner", "Laveranues Coles",
            "Fred Smoot", "Shawn Springs", "Cornelius Griffin", "Marcus Washington", "Antwaan Randle El",
            "Casey Rabach", "Jon Jansen", "Rock Cartwright", "LaRon Landry", "DeAngelo Hall", "Carlos Rogers",
            "Andre Carter", "Albert Haynesworth", "Donovan McNabb", "Colt McCoy", "Alex Smith", "Adrian Peterson",
            "Taylor Heinicke", "Sam Howell", "Case Keenum", "Jamison Crowder", "Chris Thompson", "Brandon Scherff",
            "Morgan Moses", "Preston Smith", "Landon Collins", "Kendall Fuller", "Kam Curl", "Jahan Dotson",
            "Curtis Samuel", "Logan Thomas", "Mark Moseley", "Dave Butz", "Monte Coleman", "Earnest Byner",
            "Jim Lachey", "Mark Schlereth", "Ken Houston", "Billy Kilmer", "Michael Westbrook", "Terry Allen",
            "Leslie Shepherd", "Marco Coleman", "Bruce Smith", "Deion Sanders", "Deebo Samuel", "Laremy Tunsil",
            "Frankie Luvu", "Jeremy Reaves",
        ],
    },
    "eagles": {
        "team": "Eagles", "abbr": "PHI", "since": 1985,
        "route": ["Randall Cunningham", "Bobby Taylor", "Brian Dawkins", "DeSean Jackson", "Jalen Hurts"],
        "known": [
            "Randall Cunningham", "Reggie White", "Donovan McNabb", "Brian Dawkins", "Jalen Hurts", "Jason Kelce",
            "LeSean McCoy", "Nick Foles", "Carson Wentz", "Michael Vick", "DeSean Jackson", "Brian Westbrook",
            "Fletcher Cox", "Saquon Barkley", "A.J. Brown", "DeVonta Smith", "Zach Ertz", "Brandon Graham",
            "Lane Johnson", "Jason Peters", "Jeremy Maclin", "Terrell Owens", "Jeremiah Trotter", "Tra Thomas",
            "Jon Runyan", "Troy Vincent", "Bobby Taylor", "Duce Staley", "Hugh Douglas", "David Akers",
            "Jerome Brown", "Seth Joyner", "Clyde Simmons", "Eric Allen", "Wes Hopkins", "Andre Waters",
            "Mike Quick", "Keith Byars", "Keith Jackson", "Cris Carter", "Ricky Watters", "Irving Fryar",
            "Rodney Peete", "Ty Detmer", "Koy Detmer", "Freddie Mitchell", "Todd Pinkston", "Correll Buckhalter",
            "Chad Lewis", "L.J. Smith", "Brent Celek", "Kevin Curtis", "Reggie Brown", "Lito Sheppard",
            "Sheldon Brown", "Asante Samuel", "Trent Cole", "Connor Barwin", "Malcolm Jenkins", "Jordan Mailata",
            "Jordan Hicks", "Nigel Bradham", "Darren Sproles", "Jay Ajayi", "LeGarrette Blount", "Nelson Agholor",
            "Alshon Jeffery", "Torrey Smith", "Rodney McLeod", "Dallas Goedert", "Miles Sanders", "Darius Slay",
            "Haason Reddick", "Josh Sweat", "Jalen Carter", "Jordan Davis", "Cooper DeJean", "Quinyon Mitchell",
            "Landon Dickerson", "Jake Elliott", "Cody Parkey", "Mychal Kendricks", "DeMeco Ryans", "Evan Mathis",
            "Todd Herremans", "Riley Cooper", "Sam Bradford", "Mark Sanchez", "Vinny Curry", "Bennie Logan",
            "Jevon Kearse", "A.J. Feeley", "Charlie Garner", "William Thomas", "Mike Mamula", "William Fuller",
            "Herschel Walker", "Heath Sherman", "Fred Barnett", "Calvin Williams",
        ],
    },
    "chiefs": {
        "team": "Chiefs", "abbr": "KC", "since": 1987,
        "route": ["Christian Okoye", "Derrick Thomas", "Tony Gonzalez", "Derrick Johnson", "Patrick Mahomes"],
        "known": [
            "Patrick Mahomes", "Travis Kelce", "Derrick Thomas", "Tony Gonzalez", "Jamaal Charles",
            "Priest Holmes", "Christian Okoye", "Joe Montana", "Marcus Allen", "Tyreek Hill", "Alex Smith",
            "Chris Jones", "Will Shields", "Neil Smith", "Eric Berry", "Tamba Hali", "Derrick Johnson",
            "Dante Hall", "Justin Houston", "Larry Johnson", "Trent Green", "Dwayne Bowe", "Tyrann Mathieu",
            "Jared Allen", "Steve Bono", "Rich Gannon", "Elvis Grbac", "Matt Cassel", "Nick Lowery",
            "Dustin Colquitt", "Harrison Butker", "Willie Roaf", "Brian Waters", "Tim Grunhard", "Kimble Anders",
            "Dale Carter", "Kevin Ross", "Albert Lewis", "Deron Cherry", "Barry Word", "Steve DeBerg",
            "Dave Krieg", "Willie Davis", "Andre Rison", "Tony Richardson", "Eddie Kennison", "Donnie Edwards",
            "Damon Huard", "Kareem Hunt", "Sammy Watkins", "Clyde Edwards-Helaire", "Isiah Pacheco",
            "Rashee Rice", "Xavier Worthy", "Creed Humphrey", "Trey Smith", "Joe Thuney", "Orlando Brown",
            "Eric Fisher", "Mitchell Schwartz", "Frank Clark", "Trent McDuffie", "Nick Bolton", "George Karlaftis",
            "L'Jarius Sneed", "Dontari Poe", "Marcus Peters", "Jeremy Maclin", "Brandon Flowers", "Glenn Dorsey",
            "Branden Albert", "Tyson Jackson", "Tyler Thigpen", "Brodie Croyle", "Mecole Hardman", "Chad Henne",
            "Juan Thornhill", "Willie Gay", "JuJu Smith-Schuster", "Skyy Moore", "Ryan Succop", "Thomas Jones",
            "John Alt", "Todd McNair", "Stephone Paige", "J.J. Birden", "Greg Hill", "Donnell Bennett",
            "Derrick Alexander", "Jerome Woods", "Greg Wesley", "Eric Hicks",
        ],
    },
    "raiders": {
        "team": "Raiders", "abbr": "LV", "since": 1987,
        "codes": [("RAI", "RAI", 1982, 1994), ("OAK", "OAK", 1995, 2019), ("LV", "LV", 2020, 9999)],
        "route": ["Bo Jackson", "Tim Brown", "Charles Woodson", "Derek Carr", "Maxx Crosby"],
        "known": [
            "Bo Jackson", "Charles Woodson", "Tim Brown", "Marcus Allen", "Howie Long", "Derek Carr",
            "Maxx Crosby", "Khalil Mack", "Marshawn Lynch", "Jerry Rice", "Rich Gannon", "Randy Moss",
            "Darren McFadden", "Sebastian Janikowski", "Josh Jacobs", "Davante Adams", "Brock Bowers",
            "Ashton Jeanty", "Fernando Mendoza", "Amari Cooper", "Darren Waller", "Hunter Renfrow",
            "Shane Lechler", "Nnamdi Asomugha", "Ronnie Lott", "Eric Dickerson", "Jeff George", "Jeff Hostetler",
            "Jay Schroeder", "Napoleon Kaufman", "Tyrone Wheatley", "Zack Crockett", "Charlie Garner",
            "Jerry Porter", "James Jett", "Raghib Ismail", "Steve Wisniewski", "Barret Robbins", "Lincoln Kennedy",
            "Kirk Morrison", "Rod Woodson", "Bill Romanowski", "Warren Sapp", "Richard Seymour",
            "JaMarcus Russell", "Carson Palmer", "Jason Campbell", "Kerry Collins", "Michael Bush",
            "Darrius Heyward-Bey", "Denarius Moore", "Jacoby Ford", "Zach Miller", "Justin Fargas",
            "LaMont Jordan", "Latavius Murray", "Michael Crabtree", "Jared Cook", "Jalen Richard", "Rodney Hudson",
            "Gabe Jackson", "Kolton Miller", "Donald Penn", "Bruce Irvin", "Karl Joseph", "Gareon Conley",
            "Henry Ruggs", "Nelson Agholor", "Jakobi Meyers", "Tre Tucker", "Jimmy Garoppolo", "Gardner Minshew",
            "Aidan O'Connell", "Geno Smith", "Daniel Carlson", "AJ Cole", "Greg Townsend",
            "Terry McDaniel", "Chester McGlockton", "Greg Biekert", "Harvey Williams", "Willie Gault",
            "Mervyn Fernandez", "Vann McElroy", "Matt Millen", "Steve Beuerlein", "Vince Evans",
            "Todd Christensen", "Eric Allen", "Darrell Russell", "Phillip Buchanon", "Derrick Burgess",
            "Tyler Brayton", "Robert Gallery", "Stanford Routt", "Lamarr Houston", "Rolando McClain",
            "Terrelle Pryor", "Marcel Reece",
        ],
    },
    "rams": {
        "team": "Rams", "abbr": "LA", "since": 1983,
        "codes": [("RAM", "LA", 1982, 1994), ("STL", "STL", 1995, 2001), ("SL", "STL", 2002, 2015), ("LA", "LA", 2016, 9999)],
        "route": ["Eric Dickerson", "Jackie Slater", "Isaac Bruce", "Steven Jackson", "Johnny Hekker", "Matthew Stafford"],
        "known": [
            "Kurt Warner", "Eric Dickerson", "Marshall Faulk", "Isaac Bruce", "Torry Holt", "Aaron Donald",
            "Matthew Stafford", "Cooper Kupp", "Puka Nacua", "Jared Goff", "Todd Gurley", "Steven Jackson",
            "Orlando Pace", "Jackie Slater", "Henry Ellard", "Jerome Bettis", "Jim Everett", "Marc Bulger",
            "Sam Bradford", "Kyren Williams", "Davante Adams", "Odell Beckham Jr.", "Von Miller", "Jalen Ramsey",
            "Johnny Hekker", "Flipper Anderson", "Kevin Greene", "Ricky Proehl", "Az-Zahir Hakim", "Trent Green",
            "Tony Banks", "Leonard Little", "London Fletcher", "Grant Wistrom", "D'Marco Farr", "Aeneas Williams",
            "Adam Timmerman", "Jeff Wilkins", "Robert Quinn", "Chris Long", "James Laurinaitis", "Danny Amendola",
            "Tavon Austin", "Kenny Britt", "Greg Zuerlein", "Rodger Saffold", "Andrew Whitworth", "Rob Havenstein",
            "Tyler Higbee", "Brandin Cooks", "Robert Woods", "Cam Akers", "Sony Michel", "Darrell Henderson",
            "Michael Brockers", "Alec Ogletree", "Mark Barron", "Janoris Jenkins", "Trumaine Johnson",
            "Jared Cook", "Will Witherspoon", "Brian Quick", "Case Keenum", "Nick Foles", "Sean Mannion",
            "Baker Mayfield", "Ernest Jones", "Kobie Turner", "Byron Young", "Jared Verse", "Braden Fiske",
            "Greg Bell", "Cleveland Gary", "Charles White", "Vince Ferragamo", "Nolan Cromwell", "LeRoy Irvin",
            "Jerry Gray", "Mike Lansford", "Doug Smith", "Dieter Brock", "Sean Gilbert", "Todd Lyght",
            "Kevin Carter", "Lawrence Phillips", "Chris Miller", "Keith Lyle", "Dexter McCleon",
            "Ryan Fitzpatrick", "Marcus Peters", "Ndamukong Suh", "Dante Fowler", "Clay Matthews", "Bobby Wagner",
            "Eric Weddle", "John Johnson", "Demarcus Robinson", "Tutu Atwell", "Darious Williams",
        ],
    },
    "giants": {
        "team": "Giants", "abbr": "NYG", "since": 1981,
        "route": ["Lawrence Taylor", "Michael Strahan", "Eli Manning", "Dexter Lawrence", "Malik Nabers"],
        "known": [
            "Eli Manning", "Lawrence Taylor", "Michael Strahan", "Odell Beckham Jr.", "Phil Simms",
            "Saquon Barkley", "Tiki Barber", "Victor Cruz", "Malik Nabers", "Jaxson Dart", "Jeremy Shockey",
            "Plaxico Burress", "Amani Toomer", "Harry Carson", "Carl Banks", "Mark Bavaro", "Justin Tuck",
            "Osi Umenyiora", "Jason Pierre-Paul", "Ahmad Bradshaw", "Brandon Jacobs", "David Tyree",
            "Hakeem Nicks", "Mario Manningham", "Steve Smith", "Daniel Jones", "Dexter Lawrence",
            "Sterling Shepard", "Evan Engram", "Leonard Williams", "Kayvon Thibodeaux", "Brian Burns",
            "Landon Collins", "Antonio Pierce", "Jessie Armstead", "Jason Sehorn", "Kerry Collins", "Ron Dayne",
            "Rodney Hampton", "Dave Meggett", "Ottis Anderson", "Joe Morris", "Jeff Hostetler", "Kurt Warner",
            "Dave Brown", "Danny Kanell", "Kent Graham", "Ike Hilliard", "Chris Calloway", "Leonard Marshall",
            "Pepper Johnson", "Jim Burt", "Bart Oates", "Sean Landeta", "Matt Bahr", "Raul Allegre",
            "George Martin", "Jumbo Elliott", "Mark Collins", "Everson Walls", "Stephen Baker", "Mark Ingram",
            "Keith Hamilton", "Micheal Barrow", "Shaun O'Hara", "Chris Snee", "David Diehl", "Kareem McKenzie",
            "Rich Seubert", "Lawrence Tynes", "Jeff Feagles", "Corey Webster", "Aaron Ross", "Antrel Rolle",
            "Kenny Phillips", "Mathias Kiwanuka", "Barry Cofield", "Fred Robbins", "Zak DeOssie", "Kevin Boss",
            "Rueben Randle", "Prince Amukamara", "Janoris Jenkins", "Damon Harrison", "Olivier Vernon",
            "Darius Slayton", "Kadarius Toney", "Golden Tate", "Andrew Thomas", "Xavier McKinney", "Azeez Ojulari",
            "Julian Love", "Tommy DeVito", "Tyrod Taylor", "Wan'Dale Robinson", "Cam Skattebo", "Abdul Carter",
            "Tyrone Tracy Jr.", "Will Allen",
        ],
    },
    "patriots": {
        "team": "Patriots", "abbr": "NE", "since": 1975,
        "route": ["Steve Grogan", "Doug Flutie", "Tom Brady", "David Andrews", "Drake Maye"],
        "known": [
            "Tom Brady", "Rob Gronkowski", "Drew Bledsoe", "Julian Edelman", "Randy Moss", "Tedy Bruschi",
            "Ty Law", "Wes Welker", "Vince Wilfork", "Drake Maye", "Steve Grogan", "John Hannah", "Andre Tippett",
            "Doug Flutie", "Troy Brown", "Deion Branch", "Willie McGinest", "Richard Seymour", "Adam Vinatieri",
            "Corey Dillon", "Curtis Martin", "Terry Glenn", "Ben Coates", "Matt Light", "Logan Mankins",
            "Devin McCourty", "Dont'a Hightower", "Rodney Harrison", "Lawyer Milloy", "Mike Vrabel",
            "Asante Samuel", "Darrelle Revis", "Malcolm Butler", "Stephon Gilmore", "James White",
            "LeGarrette Blount", "Danny Amendola", "Chandler Jones", "Aaron Hernandez", "Jerod Mayo",
            "Stephen Gostkowski", "David Andrews", "Matthew Slater", "Patrick Chung", "Kyle Van Noy",
            "Trey Flowers", "Sony Michel", "Mac Jones", "Cam Newton", "Jimmy Garoppolo", "Jacoby Brissett",
            "Matt Cassel", "Tony Eason", "Stanley Morgan", "Irving Fryar", "Craig James", "Mosi Tatupu",
            "Raymond Clayborn", "Mike Haynes", "Steve Nelson", "Sam Cunningham", "Russ Francis", "Bruce Armstrong",
            "Fred Marion", "Leonard Russell", "Hugh Millen", "Scott Zolak", "Chris Slade", "Dave Meggett",
            "Kevin Faulk", "David Givens", "David Patten", "Antowain Smith", "Benjamin Watson", "Laurence Maroney",
            "Danny Woodhead", "Stevan Ridley", "Shane Vereen", "Aqib Talib", "Brandon Browner", "Joe Thuney",
            "Marcus Cannon", "Nate Solder", "Sebastian Vollmer", "Dan Koppen", "Joe Andruzzi", "Ted Johnson",
            "Roman Phifer", "Matthew Judon", "Jakobi Meyers", "Kendrick Bourne", "Hunter Henry",
            "Rhamondre Stevenson", "Demario Douglas", "Christian Gonzalez", "Kyle Dugger", "Jabrill Peppers",
            "Ja'Whaun Bentley", "Deatrich Wise", "Jonathan Jones", "Joshua Uche", "Damien Harris", "N'Keal Harry",
            "Mike Onwenu", "Christian Barmore", "Joe Cardona", "Stefon Diggs", "TreVeyon Henderson",
            "Will Campbell", "Milton Williams", "Harold Landry",
        ],
    },
    "cardinals": {
        "team": "Cardinals", "abbr": "ARI", "since": 1988,
        "codes": [("PHO", "PHO", 1988, 1993), ("ARI", "ARI", 1994, 9999), ("ARZ", "ARI", 2002, 2015)],
        "route": ["Aeneas Williams", "Jake Plummer", "Adrian Wilson", "Calais Campbell", "Trey McBride"],
        "known": [
            "Larry Fitzgerald", "Kurt Warner", "Kyler Murray", "Pat Tillman", "Anquan Boldin", "Patrick Peterson",
            "Aeneas Williams", "Adrian Wilson", "Budda Baker", "Jake Plummer", "Trey McBride", "James Conner",
            "DeAndre Hopkins", "Calais Campbell", "Darnell Dockett", "Karlos Dansby", "Carson Palmer",
            "David Johnson", "Tyrann Mathieu", "Chandler Jones", "Edgerrin James", "J.J. Watt", "Emmitt Smith",
            "Boomer Esiason", "Matt Leinart", "Josh McCown", "Drew Stanton", "Dave Brown", "Kent Graham",
            "Larry Centers", "Frank Sanders", "Rob Moore", "David Boston", "Simeon Rice", "Eric Swann",
            "Kwamie Lassiter", "Ronald McKinnon", "Tim Hightower", "Steve Breaston", "Early Doucet",
            "Michael Floyd", "John Brown", "J.J. Nelson", "Andre Ellington", "Jaron Brown", "Christian Kirk",
            "Antrel Rolle", "Dominique Rodgers-Cromartie", "Bertrand Berry", "Antonio Smith", "Chike Okeafor",
            "Gerald Hayes", "Neil Rackers", "Lyle Sendlein", "Levi Brown", "Leonard Davis", "Marcel Shipp",
            "Michael Pittman", "Thomas Jones", "Bryant Johnson", "Roy Green", "Neil Lomax", "J.T. Smith",
            "Stump Mitchell", "Ernie Jones", "Luis Sharpe", "Tim McDonald", "Ken Harvey", "Ricky Proehl",
            "Timm Rosenbach", "Johnny Bailey", "Garrison Hearst", "Jamir Miller", "Eric Hill", "Seth Joyner",
            "Clyde Simmons", "Daryl Washington", "Deone Bucannon", "Haason Reddick",
            "Isaiah Simmons", "Jalen Thompson", "Byron Murphy", "D.J. Humphries", "Jared Veldheer", "Mike Iupati",
            "Justin Pugh", "Markus Golden", "Dennis Gardeck", "Zaven Collins", "Paris Johnson", "Michael Wilson",
            "Marvin Harrison Jr.", "Zach Ertz", "A.J. Green", "Marquise Brown", "Rondale Moore", "Greg Dortch",
            "Chase Edmonds", "Kenyan Drake", "Colt McCoy", "Matt Prater", "Jay Feely", "Phil Dawson",
            "Scott Player", "Chandler Catanzaro", "Justin Bethel", "Tony Jefferson", "Jermaine Gresham",
            "Kelvin Beachum", "Andy Lee", "LaRod Stephens-Howling", "Beanie Wells", "Kevin Kolb", "John Skelton",
        ],
    },
    "colts": {
        "team": "Colts", "abbr": "IND", "since": 1984,
        "route": ["Jim Harbaugh", "Marvin Harrison", "Reggie Wayne", "T.Y. Hilton", "Jonathan Taylor"],
        "known": [
            "Peyton Manning", "Andrew Luck", "Marvin Harrison", "Reggie Wayne", "Edgerrin James",
            "Dwight Freeney", "Robert Mathis", "Bob Sanders", "Dallas Clark", "Marshall Faulk", "Eric Dickerson",
            "Jim Harbaugh", "Jonathan Taylor", "T.Y. Hilton", "Adam Vinatieri", "Pat McAfee", "Jeff Saturday",
            "Joseph Addai", "Dominic Rhodes", "Quenton Nelson", "Darius Leonard", "DeForest Buckner",
            "Anthony Richardson", "Daniel Jones", "Tyler Warren", "Michael Pittman", "Philip Rivers", "Matt Ryan",
            "Joe Flacco", "Jacoby Brissett", "Frank Gore", "Jeff George", "Bill Brooks", "Albert Bentley",
            "Chris Hinton", "Ray Donaldson", "Duane Bickett", "Jon Hand", "Rohn Stark", "Dean Biasucci",
            "Jack Trudeau", "Gary Hogeboom", "Eugene Daniel", "Clarence Verdin", "Jessie Hester",
            "Quentin Coryatt", "Trev Alberts", "Tony Siragusa", "Steve Emtman", "Jeff Herrod", "Ken Dilger",
            "Marcus Pollard", "Sean Dawkins", "Floyd Turner", "Aaron Bailey", "Lamont Warren", "Zack Crockett",
            "Roosevelt Potts", "Ellis Johnson", "Jason Belser", "Cary Blanchard", "Mike Vanderjagt",
            "Hunter Smith", "Tarik Glenn", "Adam Meadows", "Ryan Diem", "Jake Scott", "Anthony Castonzo",
            "Ryan Kelly", "Braden Smith", "Gary Brackett", "Cato June", "Antoine Bethea", "Marlin Jackson",
            "Kelvin Hayden", "Raheem Brock", "Brandon Stokley", "Pierre Garcon", "Austin Collie",
            "Anthony Gonzalez", "Jerome Pathon", "E.G. Green", "Terrence Wilkins", "Jim Sorgi", "Curtis Painter",
            "Kelly Holcomb", "Donald Brown", "Ahmad Bradshaw", "Trent Richardson", "Vontae Davis", "Mike Adams",
            "D'Qwell Jackson", "Jerrell Freeman", "Coby Fleener", "Dwayne Allen", "Jack Doyle", "Donte Moncrief",
            "Chester Rogers", "Marlon Mack", "Nyheim Hines", "Zach Pascal", "Parris Campbell", "Alec Pierce",
            "Josh Downs", "Adonai Mitchell", "Kenny Moore", "Zaire Franklin", "Kwity Paye", "Grover Stewart",
            "Malik Hooker", "Eric Ebron", "Mo Alie-Cox", "Gardner Minshew", "Rigoberto Sanchez",
            "Bernhard Raimann", "Laiatu Latu", "Sauce Gardner",
        ],
    },
    "jets": {
        "team": "Jets", "abbr": "NYJ", "since": 1979,
        "route": ["Mark Gastineau", "Al Toon", "Mo Lewis", "Shaun Ellis", "Nick Folk", "Garrett Wilson"],
        "known": [
            "Joe Klecko", "Mark Gastineau", "Curtis Martin", "Wayne Chrebet", "Darrelle Revis", "Al Toon",
            "Freeman McNeil", "Wesley Walker", "Ken O'Brien", "Vinny Testaverde", "Chad Pennington",
            "Mark Sanchez", "Brett Favre", "Aaron Rodgers", "Sam Darnold", "Ryan Fitzpatrick", "Geno Smith",
            "Breece Hall", "Garrett Wilson", "Sauce Gardner", "Keyshawn Johnson", "Santonio Holmes",
            "Braylon Edwards", "LaDainian Tomlinson", "Brandon Marshall", "Eric Decker", "Nick Mangold",
            "D'Brickashaw Ferguson", "Kevin Mawae", "Mo Lewis", "Marvin Jones", "Shaun Ellis", "John Abraham",
            "Jonathan Vilma", "David Harris", "Bart Scott", "Calvin Pace", "Antonio Cromartie",
            "Muhammad Wilkerson", "Sheldon Richardson", "Leonard Williams", "Quinnen Williams", "Jamal Adams",
            "C.J. Mosley", "Demario Davis", "Thomas Jones", "Shonn Greene", "Leon Washington", "LaMont Jordan",
            "Chris Ivory", "Matt Forte", "Bilal Powell", "Jerricho Cotchery", "Laveranues Coles", "Santana Moss",
            "Dustin Keller", "Robby Anderson", "Quincy Enunwa", "Jeremy Kerley", "Jamison Crowder",
            "Elijah Moore", "Davante Adams", "Allen Lazard", "Zach Wilson", "Tim Tebow", "Michael Vick",
            "Justin Fields", "Boomer Esiason", "Browning Nagle", "Neil O'Donnell", "Glenn Foley", "Ray Lucas",
            "Richard Todd", "Pat Ryan", "Mickey Shuler", "Johnny Hector", "Marty Lyons", "Joe Fields",
            "Lance Mehl", "Greg Buttle", "Pat Leahy", "Jo-Jo Townsell", "Kyle Clifton", "James Hasty",
            "Jeff Lageman", "Dennis Byrd", "Blair Thomas", "Brad Baxter", "Rob Moore", "Johnny Mitchell",
            "Kyle Brady", "Hugh Douglas", "Aaron Glenn", "Victor Green", "Marcus Coleman", "Ray Mickens",
            "James Farrior", "Richie Anderson", "Adrian Murrell", "Jumbo Elliott", "Jason Fabini", "Kerry Rhodes",
            "Kris Jenkins", "Bryan Thomas", "Brandon Moore", "Damien Woody", "Alan Faneca", "Sione Pouha",
            "Nick Folk", "Mike Nugent", "John Hall", "Damon Harrison", "Steve McLendon", "Morris Claiborne",
            "Marcus Maye", "Mekhi Becton", "Jermaine Johnson", "Will McDonald", "Quincy Williams",
            "Tyler Conklin", "Braxton Berrios", "Corey Davis", "Le'Veon Bell", "Frank Gore", "Thomas Hennessy",
            "Joe Tippmann", "Olu Fashanu", "Alijah Vera-Tucker",
        ],
    },
    "dolphins": {
        "team": "Dolphins", "abbr": "MIA", "since": 1983,
        "route": ["Dan Marino", "Jason Taylor", "Cameron Wake", "Xavien Howard", "De'Von Achane"],
        "known": [
            "Dan Marino", "Jason Taylor", "Zach Thomas", "Ricky Williams", "Tyreek Hill", "Tua Tagovailoa",
            "Mark Clayton", "Mark Duper", "Cameron Wake", "Jaylen Waddle", "De'Von Achane", "Dwight Stephenson",
            "Richmond Webb", "Sam Madison", "Patrick Surtain", "Chris Chambers", "Ronnie Brown", "Ryan Tannehill",
            "Jarvis Landry", "Xavien Howard", "Chad Pennington", "Jay Fiedler", "Ryan Fitzpatrick",
            "Malik Willis", "Raheem Mostert", "Mike Gesicki", "DeVante Parker", "Kenny Stills",
            "Brandon Marshall", "Davone Bess", "Brian Hartline", "Ndamukong Suh", "Jaelan Phillips",
            "Bradley Chubb", "Jalen Ramsey", "Minkah Fitzpatrick", "Christian Wilkins", "Zach Sieler",
            "Emmanuel Ogbah", "Andrew Van Ginkel", "Jerome Baker", "Jevon Holland", "Reshad Jones",
            "Olivier Vernon", "Jay Ajayi", "Lamar Miller", "Reggie Bush", "Kenyan Drake", "Myles Gaskin",
            "Mike Pouncey", "Jake Long", "Richie Incognito", "Laremy Tunsil", "Terron Armstead", "Austin Jackson",
            "Randy McMichael", "Joey Porter", "Yeremiah Bell", "Channing Crowder", "Vontae Davis", "Sean Smith",
            "Randy Starks", "Paul Soliai", "Tim Bowens", "Daryl Gardener", "Trace Armstrong", "Adewale Ogunleye",
            "Brock Marion", "Terrell Buckley", "Troy Vincent", "Bryan Cox", "John Offerdahl", "Jeff Cross",
            "Louis Oliver", "Jarvis Williams", "Hugh Green", "Doug Betters", "Kim Bokamper", "Bob Baumhower",
            "Glenn Blackwood", "Lyle Blackwood", "Tony Nathan", "Woody Bennett", "Nat Moore", "Don Strock",
            "Jim Jensen", "Bruce Hardy", "Ferrell Edmunds", "Keith Jackson", "Irving Fryar", "O.J. McDuffie",
            "Tony Martin", "Oronde Gadsden", "Lamar Thomas", "Karim Abdul-Jabbar", "Terry Kirby",
            "Bernie Parmalee", "Mark Higgs", "Sammie Smith", "Lorenzo Hampton", "Troy Stradford", "Tim Ruddy",
            "Keith Sims", "Reggie Roby", "Pete Stoyanovich", "Olindo Mare", "Dan Carpenter", "Jason Sanders",
            "John Denney", "Matt Moore", "Chad Henne", "Daunte Culpepper", "Gus Frerotte", "A.J. Feeley",
            "Sammy Morris", "Brandon Fields", "Koa Misi", "Anthony Fasano", "Durham Smythe", "Jakeem Grant",
            "Mike Hull", "Jordyn Brooks", "Jonnu Smith",
        ],
    },
    "buccaneers": {
        "team": "Buccaneers", "abbr": "TB", "since": 1976,
        "route": ["Lee Roy Selmon", "James Wilder", "Paul Gruber", "Ronde Barber", "Lavonte David", "Baker Mayfield"],
        "known": [
            "Tom Brady", "Mike Evans", "Warren Sapp", "Derrick Brooks", "Mike Alstott", "Ronde Barber",
            "John Lynch", "Lee Roy Selmon", "Baker Mayfield", "Lavonte David", "Chris Godwin", "Rob Gronkowski",
            "Doug Williams", "Warrick Dunn", "Jameis Winston", "Gerald McCoy", "Vita Vea", "Simeon Rice",
            "Keyshawn Johnson", "Brad Johnson", "Keenan McCardell", "Joe Jurevicius", "Dexter Jackson",
            "Shelton Quarles", "Brian Kelly", "Martin Gramatica", "Anthony McFarland", "Greg Spires",
            "Dwight Smith", "Michael Pittman", "Michael Clayton", "Joey Galloway", "Cadillac Williams",
            "Earnest Graham", "Chris Simms", "Brian Griese", "Jeff Garcia", "Josh Freeman", "LeGarrette Blount",
            "Doug Martin", "Vincent Jackson", "Mike Williams", "Kellen Winslow", "Aqib Talib", "Barrett Ruud",
            "Donald Penn", "Davin Joseph", "Jeff Faine", "Jeremy Trueblood", "Ryan Fitzpatrick", "DeSean Jackson",
            "Cameron Brate", "O.J. Howard", "Adam Humphries", "Peyton Barber", "Ronald Jones",
            "Leonard Fournette", "Antonio Brown", "Ndamukong Suh", "Jason Pierre-Paul", "Shaquil Barrett",
            "Devin White", "Kwon Alexander", "Antoine Winfield Jr.", "Jamel Dean", "Carlton Davis",
            "Sean Murphy-Bunting", "William Gholston", "Ryan Jensen", "Ali Marpet", "Demar Dotson",
            "Donovan Smith", "Tristan Wirfs", "Bucky Irving", "Rachaad White", "Emeka Egbuka", "Cade Otton",
            "Trey Palmer", "Jalen McMillan", "Calijah Kancey", "Yaya Diaby", "Ricky Bell", "Jimmie Giles",
            "Kevin House", "James Wilder", "Gerald Carter", "Richard Wood", "Cedric Brown", "Mark Cotney",
            "David Logan", "Steve DeBerg", "Vinny Testaverde", "Steve Young", "Paul Gruber", "Randy Grimes",
            "Tony Mayberry", "Mark Carrier", "Bruce Hill", "Ricky Reynolds", "Broderick Thomas",
            "Hardy Nickerson", "Trent Dilfer", "Errict Rhett", "Reggie Cobb", "Lawrence Dawsey",
            "Courtney Hawkins", "Horace Copeland", "Jackie Harris", "Dave Moore", "Chidi Ahanotu",
            "Brad Culpepper", "Regan Upshaw", "Donnie Abraham", "Michael Husted", "Karl Williams",
            "Reidel Anthony", "Jacquez Green", "Shaun King", "Jeff Christy", "Marcus Jones", "Cosey Coleman",
            "Kenyatta Walker", "Matt Bryant", "Connor Barth", "Ryan Succop",
        ],
    },
    "titans": {
        "team": "Titans", "abbr": "TEN", "since": 1984,
        "codes": [("HOU", "HOU", 1984, 1996), ("TEN", "TEN", 1997, 9999)],
        "route": ["Warren Moon", "Bruce Matthews", "Keith Bulluck", "Brett Kern", "Jeffery Simmons", "Cam Ward"],
        "known": [
            "Warren Moon", "Steve McNair", "Eddie George", "Derrick Henry", "Chris Johnson", "Bruce Matthews",
            "Jevon Kearse", "Vince Young", "Ryan Tannehill", "Marcus Mariota", "Cam Ward", "Mike Munchak",
            "Frank Wycheck", "Keith Bulluck", "Albert Haynesworth", "Cortland Finnegan", "Derrick Mason",
            "Kevin Dyson", "Blaine Bishop", "Samari Rolle", "Kyle Vanden Bosch", "Jurrell Casey", "Kevin Byard",
            "Taylor Lewan", "Jeffery Simmons", "A.J. Brown", "DeAndre Hopkins", "Delanie Walker", "Julio Jones",
            "Harold Landry", "Brett Kern", "Rob Bironas", "Al Del Greco", "Craig Hentrich", "Brad Hopkins",
            "Benji Olson", "Michael Roos", "David Stewart", "Ernest Givins", "Drew Hill", "Haywood Jeffires",
            "Curtis Duncan", "Lorenzo White", "Mike Rozier", "Alonzo Highsmith", "Allen Pinkett", "Gary Brown",
            "Cody Carlson", "Ray Childress", "Sean Jones", "William Fuller", "Al Smith", "Bubba McDowell",
            "Cris Dishman", "Johnny Meads", "Dean Steinkuhler", "Greg Montgomery", "Tony Zendejas",
            "Chris Chandler", "Rodney Thomas", "Chris Sanders", "Willie Davis", "Yancey Thigpen", "Carl Pickens",
            "Neil O'Donnell", "Billy Volek", "Kerry Collins", "Matt Hasselbeck", "Jake Locker",
            "Zach Mettenberger", "Drew Bennett", "Tyrone Calico", "Justin McCareins", "Bo Scaife", "Erron Kinney",
            "Ben Troupe", "Travis Henry", "Chris Brown", "LenDale White", "Nate Washington", "Kenny Britt",
            "Kendall Wright", "Justin Gage", "Jared Cook", "Shonn Greene", "DeMarco Murray", "Dion Lewis",
            "Corey Davis", "Tajae Sharpe", "Adam Humphries", "Jonnu Smith", "Anthony Firkser", "Rishard Matthews",
            "Randy Moss", "Marcus Robertson", "Darryll Lewis", "Steve Jackson", "Henry Ford", "Joe Bowden",
            "Josh Evans", "Randall Godfrey", "Peter Sirmon", "David Thornton", "Chris Hope", "Michael Griffin",
            "Jason McCourty", "Alterraun Verner", "Derrick Morgan", "Brian Orakpo", "Wesley Woodyard",
            "Jayon Brown", "Rashaan Evans", "Kenny Vaccaro", "Adoree' Jackson", "Malcolm Butler", "Logan Ryan",
            "Amani Hooker", "Roger McCreary", "Ben Jones", "Jack Conklin", "Rodger Saffold", "Kevin Mawae",
            "Jake Scott", "Will Levis", "Malik Willis", "Tony Pollard", "Tyjae Spears", "Treylon Burks",
            "Chig Okonkwo", "Calvin Ridley", "Peter Skoronski", "JC Latham", "Ryan Succop",
        ],
    },
    "chargers": {
        "team": "Chargers", "abbr": "LAC", "since": 1973,
        "codes": [("SD", "SD", 1973, 2016), ("LAC", "LAC", 2017, 9999)],
        "route": ["Dan Fouts", "Leslie O'Neal", "Junior Seau", "Quentin Jammer", "Melvin Ingram", "Justin Herbert"],
        "known": [
            "LaDainian Tomlinson", "Junior Seau", "Dan Fouts", "Philip Rivers", "Antonio Gates", "Justin Herbert",
            "Kellen Winslow", "Drew Brees", "Charlie Joiner", "Rodney Harrison", "Shawne Merriman",
            "Keenan Allen", "Joey Bosa", "Derwin James", "Khalil Mack", "Natrone Means", "Stan Humphries",
            "Leslie O'Neal", "Wes Chandler", "John Jefferson", "Chuck Muncie", "Lionel James", "Fred Dean",
            "Louie Kelcher", "Gary Johnson", "Rolf Benirschke", "John Carney", "Nate Kaeding", "Mike Scifres",
            "Darren Bennett", "David Binn", "Darren Sproles", "Vincent Jackson", "Malcom Floyd", "Chris Chambers",
            "Eric Weddle", "Quentin Jammer", "Antonio Cromartie", "Shaun Phillips", "Luis Castillo",
            "Jamal Williams", "Igor Olshansky", "Stephen Cooper", "Donnie Edwards", "Nick Hardwick",
            "Kris Dielman", "Marcus McNeill", "Lorenzo Neal", "Michael Turner", "Ryan Mathews", "Danny Woodhead",
            "Mike Tolbert", "Melvin Gordon", "Austin Ekeler", "Mike Williams", "Tyrell Williams",
            "Travis Benjamin", "Hunter Henry", "Melvin Ingram", "Casey Hayward", "Jahleel Addae", "Corey Liuget",
            "Denzel Perryman", "Manti Te'o", "Desmond King", "Michael Davis", "Drue Tranquill", "Rashawn Slater",
            "Corey Linsley", "Josh Palmer", "Quentin Johnston", "Ladd McConkey", "Omarion Hampton", "Joe Alt",
            "Tuli Tuipulotu", "Cameron Dicker", "Asante Samuel Jr.", "Doug Flutie", "Ryan Leaf", "Jim Harbaugh",
            "Jim McMahon", "Mark Malone", "Billy Joe Tolliver", "John Friesz", "Marion Butts", "Rod Bernstine",
            "Ronnie Harmon", "Gary Anderson", "Tim Spencer", "Anthony Miller", "Nate Lewis", "Shawn Jefferson",
            "Tony Martin", "Mark Seay", "Alfred Pupunu", "Andre Coleman", "Stanley Richard", "Dwayne Harper",
            "Darrien Gordon", "Gill Byrd", "Vencie Glenn", "Billy Ray Smith", "Gary Plummer", "Lee Williams",
            "Burt Grossman", "Chris Mims", "Shawn Lee", "Reuben Davis", "John Parrella", "Raylee Johnson",
            "Harry Swayne", "Courtney Hall", "Vaughn Parker", "Terrell Fletcher", "Freddie Jones",
            "Curtis Conway", "Tim Dwight", "Eric Parker", "Keenan McCardell", "Reche Caldwell",
            "Charlie Whitehurst", "Billy Volek", "Don Macek", "Doug Wilkerson", "Russ Washington", "Ed White",
            "Billy Shields", "Woodrow Lowe", "Pete Holohan", "Eric Sievers", "James Brooks", "John Cappelletti",
            "Hank Bauer", "Clarence Williams", "Easton Stick", "Joshua Kelley",
        ],
    },
}

# players.csv spelling -> the name fans type
NAMES = {
    "Mike Vick": "Michael Vick", "Patrick McAfee": "Pat McAfee", "Shaquille Leonard": "Darius Leonard",
    "Chris Wells": "Beanie Wells", "Robbie Chosen": "Robby Anderson", "Olumuyiwa Fashanu": "Olu Fashanu",
    "Abdul-Karim al-Jabbar": "Karim Abdul-Jabbar",
}
SAME_MAN_GAP = 4   # seasons between two roster rows with one name that can still be one player


def name_key(n):
    return re.sub(r"\s+(jr|sr|ii|iii|iv)$", "", re.sub(r"[.']", "", n.lower())).strip()


def build_pool(cfg):
    """Everyone on one team's roster since cfg["since"], in players.json's shape."""
    import pandas as pd
    now = json.loads((ROOT / "public/handoff/players.json").read_text())
    last = 2000 + max(int(s[-2:]) for p in now["players"] for s in p["s"])
    rows = []
    for y in range(cfg["since"], last + 1):
        if y < FIRST:   # season rosters: no weekly ones exist, so injured reserve counts too
            d = get(f"r{y}.csv", f"{REL}rosters/roster_{y}.csv")
            d = d[d.status.isin(["ACT", "RES"])]
        else:
            d = get(f"rw{y}.csv", f"{REL}weekly_rosters/roster_weekly_{y}.csv", y == last)
            d = on_team(d, y)
        codes = {code: shown for code, shown, a, b in cfg.get("codes", [(cfg["abbr"], cfg["abbr"], 0, 9999)]) if a <= y <= b}
        d = d[d.team.isin(codes)]
        rows.append(d.assign(shown=d.team.map(codes))[["season", "full_name", "position", "gsis_id", "headshot_url", "shown"]])
    r = pd.concat(rows)
    # Some 1980s rows have no player id. Use the id from the same name's other
    # seasons, or make one from the name.
    # Only when the seasons are close: the 1980s 49ers cornerback Eric Wright is
    # not the one who played there in 2013.
    ids = {}
    for n, i, y in r[r.gsis_id.notna()][["full_name", "gsis_id", "season"]].itertuples(index=False):
        ids.setdefault(name_key(n), []).append((int(y), i))
    def pid_for(i, n, y):
        if isinstance(i, str):
            return i
        gap, near = min(((abs(y - s), j) for s, j in ids.get(name_key(n), [])), default=(99, None))
        return near if gap <= SAME_MAN_GAP else "x-" + name_key(n).replace(" ", "-")
    r["id"] = [pid_for(i, n, int(y)) for i, n, y in zip(r.gsis_id, r.full_name, r.season)]
    people = get("players.csv", f"{REL}players/players.csv").set_index("gsis_id")
    fame = {name_key(n): i for i, n in enumerate(cfg["known"])}
    schools, players = {}, []
    for pid, g in r.groupby("id"):
        row = people.loc[pid] if pid in people.index else None
        txt = lambda v: v if isinstance(v, str) else ""
        name = txt(row.display_name) if row is not None else g.full_name.iloc[-1]
        name = NAMES.get(name, name)
        shots = ([txt(row.headshot)] if row is not None else []) + [txt(h) for h in g.headshot_url[::-1]]
        shot = next((h.split("/image/", 1)[1] for h in shots if "/image/" in h), "")
        col = [c.strip() for c in txt(row.college_name).split(";") if c.strip()] if row is not None else []
        stints = sorted({(int(y), t) for y, t in zip(g.season, g.shown)})
        years = [y for y, _ in stints]
        k = fame.get(name_key(name))
        players.append({"id": pid, "n": name, "p": (txt(row.position) if row is not None else "") or txt(g.position.iloc[-1]),
                        "c": [schools.setdefault(c, len(schools)) for c in col],
                        "s": [f"{t}{y % 100:02d}" for y, t in stints], "h": shot, "f": int(k is not None),
                        # after the known names, longer-serving players rank higher
                        "r": k if k is not None else len(fame) + 20 * max(0, 15 - len(years))})
    missing = set(fame) - {name_key(p["n"]) for p in players}
    assert not missing, f"not on a {cfg['team']} roster: {missing}"
    players.sort(key=lambda p: (p["r"], p["n"]))
    mark(players)   # free photos for players whose NFL photo is a blank helmet
    return {"since": cfg["since"], "only": cfg["team"], "colleges": list(schools), "coaches": {}, "players": players}


def drive(tid, cfg, refresh):
    f = ROOT / f"public/handoff/pools/{tid}.json"
    if refresh or not f.exists():
        f.parent.mkdir(exist_ok=True)
        f.write_text(json.dumps(build_pool(cfg), separators=(",", ":")))
    g = Graph(json.loads(f.read_text()))
    ix = {p["n"]: i for i, p in reversed(list(enumerate(g.P)))}
    route = [ix[n] for n in cfg["route"]]
    dist, routes, _ = g.bfs(route[0])
    for a, b in zip(route, route[1:]):
        assert b in g.mates[a], f"{tid}: {g.P[a]['n']} and {g.P[b]['n']} were never teammates"
    assert dist[route[-1]] == len(route) - 1, f"{tid}: a shorter chain exists ({dist[route[-1]]} links)"
    print(f"{tid}: {' -> '.join(cfg['route'])} ({len(g.P)} players, {routes[route[-1]]} shortest chains)")
    ids = [g.P[i]["id"] for i in route]
    return {"a": ids[0], "b": ids[-1], "par": len(ids) - 1, "route": ids, "alts": [], "wild": False,
            "label": f"{cfg['team']} Handoff", "team": cfg["team"], "pool": tid,
            "from": cfg["route"][0], "to": cfg["route"][-1]}


def main():
    data = json.loads((ROOT / "public/handoff/players.json").read_text())
    g = Graph(data)
    P = g.P
    ix = {p["n"]: i for i, p in enumerate(P)}
    out = {}
    for tid, (team, a, b, via) in PAIRS.items():
        ia, ib, iv = ix[a], ix[b], ix[via]
        assert ib not in g.mates[ia], f"{tid}: {a} and {b} were teammates"
        con = connectors(g, ia, ib)
        assert iv in con and not con[iv], f"{tid}: {via} doesn't link {a} and {b}"
        alts = [iv] + sorted((u for u in con if not con[u] and u != iv and P[u]["r"] < KNOWN_OFF), key=lambda u: P[u]["r"])[:4]
        out[tid] = {"a": P[ia]["id"], "b": P[ib]["id"], "par": 2,
                    "route": [P[ia]["id"], P[iv]["id"], P[ib]["id"]],
                    "alts": [P[u]["id"] for u in alts], "wild": False,
                    "label": f"{team} Handoff", "team": team, "from": a, "to": b}
        print(f"{tid}: {a} -> {b} via {', '.join(P[u]['n'] for u in alts)}")
    for tid, cfg in DRIVES.items():
        out[tid] = drive(tid, cfg, "--refresh" in sys.argv[1:])
    (ROOT / "public/handoff/teams.json").write_text(json.dumps(out, indent=1) + "\n")


if __name__ == "__main__":
    main()
