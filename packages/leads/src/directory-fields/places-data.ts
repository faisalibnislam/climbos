// The offline place list the distance filter, smart search ("near Chicago")
// and "fill missing places from coordinates" use. No paid or online geocoding.
//
// This is a STARTER list of large cities (name|region|country|lat|lng|population
// in thousands), coordinates to two decimal places, written for climbOS. The
// region is filled for the US, Canada and Australia only (the codes the
// Directory's places use); elsewhere it's empty. The plan is to replace it with
// GeoNames cities15000 (CC BY 4.0, credited in NOTICE) converted by
// `node scripts/geo-places.mjs <cities15000.txt>`, once the owner has approved
// downloading it; the format and every caller stay the same.

export const PLACES_SOURCE = "climbOS starter list";

export const PLACES_DATA = `New York|NY|US|40.71|-74.01|8336
Los Angeles|CA|US|34.05|-118.24|3898
Chicago|IL|US|41.88|-87.63|2746
Houston|TX|US|29.76|-95.37|2304
Phoenix|AZ|US|33.45|-112.07|1608
Philadelphia|PA|US|39.95|-75.17|1603
San Antonio|TX|US|29.42|-98.49|1434
San Diego|CA|US|32.72|-117.16|1386
Dallas|TX|US|32.78|-96.80|1304
San Jose|CA|US|37.34|-121.89|1013
Austin|TX|US|30.27|-97.74|961
Jacksonville|FL|US|30.33|-81.66|949
Fort Worth|TX|US|32.76|-97.33|918
Columbus|OH|US|39.96|-83.00|905
Indianapolis|IN|US|39.77|-86.16|887
Charlotte|NC|US|35.23|-80.84|874
San Francisco|CA|US|37.77|-122.42|873
Seattle|WA|US|47.61|-122.33|737
Denver|CO|US|39.74|-104.99|715
Washington|DC|US|38.91|-77.04|689
Nashville|TN|US|36.16|-86.78|689
Oklahoma City|OK|US|35.47|-97.52|681
El Paso|TX|US|31.76|-106.49|678
Boston|MA|US|42.36|-71.06|675
Portland|OR|US|45.52|-122.68|652
Las Vegas|NV|US|36.17|-115.14|641
Detroit|MI|US|42.33|-83.05|639
Memphis|TN|US|35.15|-90.05|633
Louisville|KY|US|38.25|-85.76|633
Baltimore|MD|US|39.29|-76.61|585
Milwaukee|WI|US|43.04|-87.91|577
Albuquerque|NM|US|35.08|-106.65|564
Tucson|AZ|US|32.22|-110.97|542
Fresno|CA|US|36.74|-119.79|542
Sacramento|CA|US|38.58|-121.49|524
Kansas City|MO|US|39.10|-94.58|508
Mesa|AZ|US|33.42|-111.83|504
Atlanta|GA|US|33.75|-84.39|498
Omaha|NE|US|41.26|-95.94|486
Colorado Springs|CO|US|38.83|-104.82|478
Raleigh|NC|US|35.78|-78.64|467
Long Beach|CA|US|33.77|-118.19|466
Virginia Beach|VA|US|36.85|-75.98|459
Miami|FL|US|25.76|-80.19|442
Oakland|CA|US|37.80|-122.27|440
Minneapolis|MN|US|44.98|-93.27|429
Tulsa|OK|US|36.15|-95.99|413
Bakersfield|CA|US|35.37|-119.02|403
Wichita|KS|US|37.69|-97.34|397
Arlington|TX|US|32.74|-97.11|394
Aurora|CO|US|39.73|-104.83|386
Tampa|FL|US|27.95|-82.46|384
New Orleans|LA|US|29.95|-90.07|383
Cleveland|OH|US|41.50|-81.69|372
Honolulu|HI|US|21.31|-157.86|350
Anaheim|CA|US|33.84|-117.91|346
Lexington|KY|US|38.04|-84.50|322
Corpus Christi|TX|US|27.80|-97.40|317
Riverside|CA|US|33.95|-117.40|314
Newark|NJ|US|40.74|-74.17|311
St. Paul|MN|US|44.95|-93.09|311
Santa Ana|CA|US|33.75|-117.87|310
Cincinnati|OH|US|39.10|-84.51|309
Irvine|CA|US|33.68|-117.83|307
Orlando|FL|US|28.54|-81.38|307
Pittsburgh|PA|US|40.44|-80.00|302
St. Louis|MO|US|38.63|-90.20|301
Greensboro|NC|US|36.07|-79.79|299
Jersey City|NJ|US|40.73|-74.08|292
Anchorage|AK|US|61.22|-149.90|291
Plano|TX|US|33.02|-96.70|285
Durham|NC|US|35.99|-78.90|283
Buffalo|NY|US|42.89|-78.88|278
Madison|WI|US|43.07|-89.40|269
Reno|NV|US|39.53|-119.81|264
Scottsdale|AZ|US|33.49|-111.93|241
Boise|ID|US|43.62|-116.20|235
Spokane|WA|US|47.66|-117.43|228
Richmond|VA|US|37.54|-77.44|226
Des Moines|IA|US|41.59|-93.62|214
Rochester|NY|US|43.16|-77.61|211
Little Rock|AR|US|34.75|-92.29|202
Salt Lake City|UT|US|40.76|-111.89|200
Birmingham|AL|US|33.52|-86.80|200
Grand Rapids|MI|US|42.96|-85.67|198
Sioux Falls|SD|US|43.55|-96.73|192
Knoxville|TN|US|35.96|-83.92|190
Providence|RI|US|41.82|-71.41|190
Fort Lauderdale|FL|US|26.12|-80.14|182
Jackson|MS|US|32.30|-90.18|153
Charleston|SC|US|32.78|-79.93|150
Bridgeport|CT|US|41.19|-73.20|148
Savannah|GA|US|32.08|-81.09|147
Columbia|SC|US|34.00|-81.03|136
Stamford|CT|US|41.05|-73.54|135
Santa Clara|CA|US|37.35|-121.95|127
Fargo|ND|US|46.88|-96.79|125
Ann Arbor|MI|US|42.28|-83.74|123
Hartford|CT|US|41.76|-72.68|121
Cambridge|MA|US|42.37|-71.11|118
Billings|MT|US|45.78|-108.50|117
Manchester|NH|US|42.99|-71.46|115
Boulder|CO|US|40.01|-105.27|108
Albany|NY|US|42.65|-73.76|99
Mountain View|CA|US|37.39|-122.08|82
Wilmington|DE|US|39.74|-75.55|71
Portland|ME|US|43.66|-70.26|68
Palo Alto|CA|US|37.44|-122.14|68
Cheyenne|WY|US|41.14|-104.82|65
White Plains|NY|US|41.03|-73.76|58
Charleston|WV|US|38.35|-81.63|48
Burlington|VT|US|44.48|-73.21|45
San Juan||PR|18.47|-66.11|342
Toronto|ON|CA|43.65|-79.38|2794
Montréal|QC|CA|45.50|-73.57|1762
Calgary|AB|CA|51.05|-114.07|1306
Ottawa|ON|CA|45.42|-75.70|1017
Edmonton|AB|CA|53.55|-113.49|1010
Winnipeg|MB|CA|49.90|-97.14|749
Mississauga|ON|CA|43.59|-79.64|717
Vancouver|BC|CA|49.28|-123.12|662
Hamilton|ON|CA|43.26|-79.87|569
Surrey|BC|CA|49.19|-122.85|568
Québec City|QC|CA|46.81|-71.21|549
Halifax|NS|CA|44.65|-63.58|439
London|ON|CA|42.98|-81.25|422
Saskatoon|SK|CA|52.13|-106.67|266
Kitchener|ON|CA|43.45|-80.49|256
Regina|SK|CA|50.45|-104.61|226
St. John's|NL|CA|47.56|-52.71|110
Victoria|BC|CA|48.43|-123.37|92
Sydney|NSW|AU|-33.87|151.21|5312
Melbourne|VIC|AU|-37.81|144.96|5078
Brisbane|QLD|AU|-27.47|153.03|2560
Perth|WA|AU|-31.95|115.86|2125
Adelaide|SA|AU|-34.93|138.60|1376
Gold Coast|QLD|AU|-28.02|153.40|700
Canberra|ACT|AU|-35.28|149.13|431
Newcastle|NSW|AU|-32.93|151.78|322
Hobart|TAS|AU|-42.88|147.33|247
Darwin|NT|AU|-12.46|130.84|147
Auckland||NZ|-36.85|174.76|1660
Wellington||NZ|-41.29|174.78|215
Christchurch||NZ|-43.53|172.64|380
Suva||FJ|-18.14|178.44|93
London||GB|51.51|-0.13|8982
Birmingham||GB|52.49|-1.89|1145
Manchester||GB|53.48|-2.24|553
Glasgow||GB|55.86|-4.25|635
Leeds||GB|53.80|-1.55|793
Liverpool||GB|53.41|-2.98|498
Sheffield||GB|53.38|-1.47|584
Edinburgh||GB|55.95|-3.19|527
Bristol||GB|51.45|-2.59|467
Cardiff||GB|51.48|-3.18|362
Leicester||GB|52.64|-1.13|355
Belfast||GB|54.60|-5.93|345
Nottingham||GB|52.95|-1.15|332
Newcastle upon Tyne||GB|54.98|-1.62|300
Southampton||GB|50.91|-1.40|253
Brighton||GB|50.82|-0.14|229
Aberdeen||GB|57.15|-2.09|198
Reading||GB|51.45|-0.97|174
Oxford||GB|51.75|-1.26|152
Cambridge||GB|52.21|0.12|146
Dublin||IE|53.35|-6.26|1173
Cork||IE|51.90|-8.47|210
Galway||IE|53.27|-9.05|80
Paris||FR|48.86|2.35|2161
Marseille||FR|43.30|5.37|870
Lyon||FR|45.76|4.84|516
Toulouse||FR|43.60|1.44|479
Nice||FR|43.70|7.27|342
Berlin||DE|52.52|13.40|3645
Hamburg||DE|53.55|9.99|1841
Munich||DE|48.14|11.58|1472
Cologne||DE|50.94|6.96|1086
Frankfurt||DE|50.11|8.68|753
Stuttgart||DE|48.78|9.18|635
Düsseldorf||DE|51.23|6.78|619
Madrid||ES|40.42|-3.70|3223
Barcelona||ES|41.39|2.17|1620
Valencia||ES|39.47|-0.38|791
Seville||ES|37.39|-5.98|688
Lisbon||PT|38.72|-9.14|545
Porto||PT|41.15|-8.61|232
Rome||IT|41.90|12.50|2873
Milan||IT|45.46|9.19|1352
Naples||IT|40.85|14.27|959
Turin||IT|45.07|7.69|870
Amsterdam||NL|52.37|4.90|873
Rotterdam||NL|51.92|4.48|651
The Hague||NL|52.07|4.30|545
Brussels||BE|50.85|4.35|1209
Antwerp||BE|51.22|4.40|529
Luxembourg||LU|49.61|6.13|125
Zurich||CH|47.38|8.54|421
Geneva||CH|46.20|6.14|203
Vienna||AT|48.21|16.37|1897
Copenhagen||DK|55.68|12.57|794
Stockholm||SE|59.33|18.07|975
Gothenburg||SE|57.71|11.97|583
Oslo||NO|59.91|10.75|697
Helsinki||FI|60.17|24.94|656
Reykjavik||IS|64.15|-21.94|131
Tallinn||EE|59.44|24.75|437
Riga||LV|56.95|24.11|614
Vilnius||LT|54.69|25.28|588
Warsaw||PL|52.23|21.01|1794
Kraków||PL|50.06|19.94|780
Prague||CZ|50.08|14.44|1309
Budapest||HU|47.50|19.04|1752
Bucharest||RO|44.43|26.10|1830
Athens||GR|37.98|23.73|664
Istanbul||TR|41.01|28.98|15460
Ankara||TR|39.93|32.86|5663
Kyiv||UA|50.45|30.52|2962
Moscow||RU|55.76|37.62|12506
Tel Aviv||IL|32.09|34.78|460
Jerusalem||IL|31.77|35.21|936
Dubai||AE|25.20|55.27|3331
Abu Dhabi||AE|24.45|54.38|1483
Doha||QA|25.29|51.53|956
Riyadh||SA|24.71|46.68|7676
Cairo||EG|30.04|31.24|9540
Lagos||NG|6.52|3.38|15388
Accra||GH|5.60|-0.19|2291
Nairobi||KE|-1.29|36.82|4397
Addis Ababa||ET|9.03|38.74|3384
Kigali||RW|-1.95|30.06|1133
Johannesburg||ZA|-26.20|28.05|5635
Cape Town||ZA|-33.92|18.42|4618
Casablanca||MA|33.57|-7.59|3359
Mumbai||IN|19.08|72.88|12478
Delhi||IN|28.61|77.21|11034
Bengaluru||IN|12.97|77.59|8443
Hyderabad||IN|17.39|78.49|6810
Chennai||IN|13.08|80.27|4681
Kolkata||IN|22.57|88.36|4497
Pune||IN|18.52|73.86|3124
Gurugram||IN|28.46|77.03|877
Karachi||PK|24.86|67.01|14910
Lahore||PK|31.55|74.34|11126
Dhaka||BD|23.81|90.41|8906
Colombo||LK|6.93|79.86|753
Singapore||SG|1.35|103.82|5686
Kuala Lumpur||MY|3.14|101.69|1982
Bangkok||TH|13.76|100.50|8305
Jakarta||ID|-6.21|106.85|10562
Manila||PH|14.60|120.98|1846
Ho Chi Minh City||VN|10.82|106.63|8993
Hanoi||VN|21.03|105.85|8054
Hong Kong||HK|22.32|114.17|7482
Taipei||TW|25.03|121.57|2646
Shanghai||CN|31.23|121.47|24870
Beijing||CN|39.90|116.41|21540
Shenzhen||CN|22.54|114.06|17494
Guangzhou||CN|23.13|113.26|18676
Seoul||KR|37.57|126.98|9776
Tokyo||JP|35.68|139.69|13960
Osaka||JP|34.69|135.50|2691
Mexico City||MX|19.43|-99.13|9209
Guadalajara||MX|20.66|-103.35|1385
Monterrey||MX|25.69|-100.32|1142
São Paulo||BR|-23.55|-46.63|12325
Rio de Janeiro||BR|-22.91|-43.17|6748
Buenos Aires||AR|-34.60|-58.38|3075
Santiago||CL|-33.45|-70.67|6257
Bogotá||CO|4.71|-74.07|7181
Medellín||CO|6.24|-75.58|2569
Lima||PE|-12.05|-77.04|9752
Caracas||VE|10.48|-66.90|2245
Montevideo||UY|-34.90|-56.16|1319
Panama City||PA|8.98|-79.52|880
San José||CR|9.93|-84.08|342`;
