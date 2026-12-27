[out:json][timeout:120];
area["ISO3166-1"="TN"][admin_level=2]->.tn;
(
  nwr["shop"~"^(supermarket|convenience|greengrocer|butcher|seafood|wholesale|deli|general|dairy|frozen_food|health_food|bakery)$"](area.tn);
  nwr["amenity"="marketplace"](area.tn);
);
out center tags;
