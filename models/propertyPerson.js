const { DataTypes } = require("sequelize");
const sequelize = require("../config/database");

const PropertyPerson = sequelize.define(
  "PropertyPerson",
  {
    access_revision: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 1,
    },
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    property_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: "properties",
        key: "id",
      },
    },
    user_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: "users",
        key: "id",
      },
    },
    relationship_type: {
      type: DataTypes.ENUM(
        "owner",
        "buyer",
        "seller",
        "landlord",
        "tenant",
        "investor",
        "agent",
        "manager",
        "contractor",
        "lender",
        "insurer",
        "viewer",
        "other",
      ),
      allowNull: false,
    },
    relationship_status: {
      type: DataTypes.ENUM("invited", "active", "ended", "revoked", "disputed"),
      allowNull: false,
      defaultValue: "active",
    },
    permission_level: {
      type: DataTypes.ENUM("read", "contribute", "manage", "admin"),
      allowNull: false,
      defaultValue: "read",
    },
    is_primary: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    start_date: {
      type: DataTypes.DATEONLY,
      allowNull: true,
    },
    end_date: {
      type: DataTypes.DATEONLY,
      allowNull: true,
    },
    verification_status: {
      type: DataTypes.ENUM(
        "unverified",
        "user_confirmed",
        "evidence_verified",
        "partner_verified",
        "disputed",
      ),
      allowNull: false,
      defaultValue: "unverified",
    },
    source_type: {
      type: DataTypes.ENUM(
        "manual",
        "user_profile",
        "document",
        "partner_api",
        "system",
      ),
      allowNull: false,
      defaultValue: "manual",
    },
    source_ref: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
  },
  {
    tableName: "property_people",
    underscored: true,
    timestamps: true,
    hooks: {
      beforeBulkUpdate(options) {
        const protectedFields = [
          "relationship_status",
          "relationship_type",
          "permission_level",
          "start_date",
          "end_date",
          "user_id",
          "property_id",
          "access_revision",
        ];
        if (
          protectedFields.some((name) =>
            Object.prototype.hasOwnProperty.call(options.attributes, name),
          )
        )
          throw new Error(
            "Relationship authority changes require a locked instance transition",
          );
      },
      beforeValidate(row) {
        if (row.isNewRecord) {
          row.access_revision = 1;
          return;
        }
        const protectedFields = [
          "relationship_status",
          "relationship_type",
          "permission_level",
          "start_date",
          "end_date",
          "user_id",
          "property_id",
        ];
        const changed = protectedFields.some((name) => row.changed(name));
        if (changed) {
          if (
            ["ended", "revoked"].includes(
              row._previousDataValues.relationship_status,
            ) &&
            row.relationship_status === "active"
          )
            throw new Error(
              "Create a new relationship after departure or revocation",
            );
          row.access_revision =
            Number(row._previousDataValues.access_revision) + 1;
        } else row.access_revision = row._previousDataValues.access_revision;
      },
    },
  },
);

module.exports = PropertyPerson;
