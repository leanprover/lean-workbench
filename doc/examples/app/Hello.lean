/-- Doubles a natural number. -/
def double (n : Nat) : Nat := 2 * n

/-- Greets someone by name. -/
def greet (name : String) : String := s!"Hello, {name}!"

theorem double_add (m n : Nat) : double (m + n) = double m + double n := by
  unfold double; omega
