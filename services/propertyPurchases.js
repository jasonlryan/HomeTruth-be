const models = require("../models");
module.exports = require("./propertyPurchaseService").createPurchaseService({
  Purchase: models.PropertyPurchase,
  Property: models.Property,
  Person: models.PropertyPerson,
  Document: models.UserDocument,
  PropertyDocument: models.PropertyDocument,
  Evidence: models.EvidenceSource,
  db: require("../config/database"),
});
