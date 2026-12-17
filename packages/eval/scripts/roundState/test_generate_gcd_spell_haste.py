import tempfile
import unittest
from pathlib import Path

from generate_gcd_spell_haste import class_haste


class WarriorHaste(unittest.TestCase):
    def test_class_membership_and_mask(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)

            def table(name, header, *rows):
                (root / f"{name}-test.csv").write_text("\n".join((header, *rows)) + "\n")

            table("SkillLineAbility", "ID,Spell,SkillLine,AcquireMethod,ClassMask,MinSkillLineRank,"
                  "SupercedesSpell,RaceMasks_0,RaceMasks_1", "31155,137047,840,2,0,1,0,0,0")
            table("SkillLine", "ID,CategoryID,ParentSkillLineID", "840,7,0")
            table("SkillRaceClassInfo", "ID,SkillID,ClassMask,Availability,MinLevel,RaceMasks_0,RaceMasks_1",
                  "1084,840,1,1,0,-1,-1")
            table("ChrSpecialization", "ID,ClassID", "71,1", "72,1", "73,1", "1446,1")
            table("SpellMisc", "SpellID,DifficultyID,Attributes_0", "137047,0,464")
            table("SpellEffect", "ID,SpellID,DifficultyID,Effect,EffectAura,EffectBasePointsF,PvpMultiplier,"
                  "ImplicitTarget_0,ImplicitTarget_1,EffectSpellClassMask_0,EffectSpellClassMask_1,"
                  "EffectSpellClassMask_2,EffectSpellClassMask_3", "188987,137047,0,6,417,100,1,1,0,256,0,0,0")
            table("SpellCategories", "SpellID,DifficultyID,StartRecoveryCategory", "1,0,133", "4,0,150")
            header = "ID,SpellID,SpellClassSet,SpellClassMask_0,SpellClassMask_1,SpellClassMask_2,SpellClassMask_3"
            rows = ["0,137047,4,0,0,0,0", "11,1,4,257,0,0,0", "12,2,5,256,0,0,0",
                    "13,3,4,0,256,0,0", "14,4,4,256,0,0,0", "15,5,4,256,0,0,0"]
            table("SpellClassOptions", header, *rows)
            clocks = {"byDurationMs": {"1500": ["1", "2", "3", "4"]}}
            args = (root, "test", clocks, "137047", "840", 1, ["71", "72", "73"], "4")
            self.assertEqual(class_haste(*args)["targets"], {"1": "11"})
            with self.assertRaisesRegex(ValueError, "family"):
                class_haste(*args[:-1], "15")
            with self.assertRaisesRegex(ValueError, "passive"):
                class_haste(*args[:-2], ["263"], "4")
            table("SpellMisc", "SpellID,DifficultyID,Attributes_0", "137047,0,0")
            with self.assertRaisesRegex(ValueError, "passive"):
                class_haste(*args)
            table("SpellMisc", "SpellID,DifficultyID,Attributes_0", "137047,0,464")
            table("SpellClassOptions", header, *rows, "16,1,5,256,0,0,0")
            with self.assertRaisesRegex(ValueError, "Ambiguous"):
                class_haste(*args)


class SolarGrace(unittest.TestCase):
    def test_label_override_is_required(self):
        from generate_gcd_spell_haste import solar_grace
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)

            def table(name, header, *rows):
                (root / f"{name}-test.csv").write_text("\n".join((header, *rows)) + "\n")

            table("TraitDefinitionEffectPoints", "ID,TraitDefinitionID,EffectIndex,OperationType,CurveID",
                  "1,999,0,0,777")
            table("TraitDefinition", "ID,SpellID", "11,431404")
            table("TraitNodeEntry", "ID,TraitDefinitionID,MaxRanks", "12,11,1")
            table("TraitNodeXTraitNodeEntry", "TraitNodeEntryID,TraitNodeID", "12,13")
            table("SpellMisc", "SpellID,DifficultyID,DurationIndex,Attributes_0", "431404,0,0,192")
            table("SpecializationSpells", "SpellID,SpecID", "137027,70", "137029,65")
            table("SpellClassOptions", "SpellID,SpellClassMask_0,SpellClassMask_1,SpellClassMask_2,SpellClassMask_3",
                  "431404,0,0,0,0")
            table("SpellLabel", "ID,LabelID,SpellID", "14,6331,431404")
            table("SpellEffect", "ID,SpellID,DifficultyID,EffectIndex,Effect,EffectAura,EffectMiscValue_0,"
                  "EffectMiscValue_1,PvpMultiplier,EffectBasePointsF,EffectSpellClassMask_0,"
                  "EffectSpellClassMask_1,EffectSpellClassMask_2,EffectSpellClassMask_3",
                  "15,431404,0,0,6,193,0,0,1,5,0,0,0,0", "16,137027,0,20,6,219,3,6331,1,-3,0,0,0,0")
            result = solar_grace(root, "test")
            self.assertEqual(result["pct"] + result["ret"]["delta"], 2)
            self.assertEqual(result["holySpec"], "65")
            for name, before, after in (
                ("TraitDefinitionEffectPoints", "1,999,0", "1,11,0"),
                ("SpecializationSpells", "137027,70", "137027,70\n137027,65"),
                ("SpellEffect", "16,137027", "17,431404,0,1,6,193,0,0,1,-2,0,0,0,0\n16,137027"),
                ("SpellEffect", "16,137027", "17,431404,1,0,6,193,0,0,1,-2,0,0,0,0\n16,137027"),
                ("TraitNodeEntry", "12,11,1", "12,11,1\n99,11,2"),
                ("SpellMisc", "0,192", "0,0"),
                ("SpellEffect", "1,5,0,0,0,0", "1,6,0,0,0,0"),
                ("SpellEffect", "1,-3,0,0,0,0", "1,-4,0,0,0,0"),
                ("SpellEffect", "1,5,0,0,0,0", "1,5,1,0,0,0"),
                ("SpellClassOptions", "431404,0", "431404,1"),
                ("SpecializationSpells", "137029,65", "137029,66"),
            ):
                path = root / f"{name}-test.csv"
                original = path.read_text()
                path.write_text(original.replace(before, after))
                with self.subTest(name=name, after=after), self.assertRaises(ValueError):
                    solar_grace(root, "test")
                path.write_text(original)
            effects = root / "SpellEffect-test.csv"
            original = effects.read_text()
            for label in ("6331", "16"):
                table("SpellLabel", "ID,LabelID,SpellID", "14,6331,431404", "15,16,431404")
                effects.write_text(original + f"17,137029,0,5,6,219,3,{label},1,-2,0,0,0,0\n")
                with self.assertRaisesRegex(ValueError, "modifiers"):
                    solar_grace(root, "test")
            effects.write_text(original)
            table("SpellLabel", "ID,LabelID,SpellID", "14,6331,999")
            with self.assertRaisesRegex(ValueError, "SpellLabel"):
                solar_grace(root, "test")
